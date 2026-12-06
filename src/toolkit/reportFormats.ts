// F27-FR-22 — the CI-native report formats. A command that checks files
// (`validate`, `lint`, `diff --check`, `test`) describes what it found as
// checked items; this module writes them as GitHub Actions workflow commands, a
// SARIF 2.1.0 log or a JUnit XML report. The exit code is the command's, never
// the format's.

/** The report formats `--format` accepts. */
export const REPORT_FORMATS = ['text', 'json', 'github', 'sarif', 'junit'] as const;
export type ReportFormat = typeof REPORT_FORMATS[number];

export function isReportFormat(value: string | undefined): value is ReportFormat {
  return (REPORT_FORMATS as readonly string[]).includes(value as string);
}

/** One thing a check found. `error` and `warning` fail the item; `note` does not. */
export interface Finding {
  message: string;
  /** 1-based line, when the finding has a place in the file. */
  line?: number;
  level: 'error' | 'warning' | 'note';
  ruleId?: string;
}

/** One checked file, or one case of a test suite. */
export interface CheckedItem {
  /** The file, as given or matched (relative to the working directory). */
  file: string;
  /** The JUnit test case name; the file when absent. */
  name?: string;
  findings: Finding[];
  /** Set when the item could not be checked at all (unreadable, unparseable). */
  error?: string;
}

/** The repository the SARIF driver points at. */
const INFORMATION_URI = 'https://github.com/samdidos/vscode-json-schema-preview';

const failing = (item: CheckedItem): Finding[] => item.findings.filter((f) => f.level !== 'note');

// ── GitHub Actions workflow commands ─────────────────────────────────────────

const escapeData = (s: string): string => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escapeProperty = (s: string): string => escapeData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');

const COMMAND = { error: 'error', warning: 'warning', note: 'notice' } as const;

/** One `::error` / `::warning` / `::notice` line per finding, and per item that could not be checked. */
export function renderGithub(items: CheckedItem[]): string {
  const lines: string[] = [];
  for (const item of items) {
    const file = `file=${escapeProperty(item.file)}`;
    if (item.error !== undefined) { lines.push(`::error ${file}::${escapeData(item.error)}`); }
    for (const f of item.findings) {
      const line = f.line === undefined ? '' : `,line=${f.line}`;
      const title = f.ruleId ? `,title=${escapeProperty(f.ruleId)}` : '';
      const subject = item.name ? `${item.name}: ` : '';
      lines.push(`::${COMMAND[f.level]} ${file}${line}${title}::${escapeData(subject + f.message)}`);
    }
  }
  return lines.length ? `${lines.join('\n')}\n` : '';
}

// ── SARIF 2.1.0 ──────────────────────────────────────────────────────────────

/** A SARIF 2.1.0 log with one run of `jstk <command>` and one result per finding. */
export function renderSarif(items: CheckedItem[], command: string): string {
  const results: object[] = [];
  const ruleIds = new Set<string>();
  const result = (file: string, message: string, level: Finding['level'], line?: number, ruleId?: string): object => {
    if (ruleId) { ruleIds.add(ruleId); }
    return {
      ...(ruleId ? { ruleId } : {}),
      level,
      message: { text: message },
      locations: [{
        physicalLocation: {
          artifactLocation: { uri: file.replace(/\\/g, '/') },
          ...(line === undefined ? {} : { region: { startLine: line } }),
        },
      }],
    };
  };
  for (const item of items) {
    const subject = item.name ? `${item.name}: ` : '';
    if (item.error !== undefined) { results.push(result(item.file, item.error, 'error', undefined, 'unreadable-file')); }
    for (const f of item.findings) { results.push(result(item.file, subject + f.message, f.level, f.line, f.ruleId)); }
  }
  const log = {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [{
      tool: {
        driver: {
          name: 'jstk',
          fullName: `jstk ${command}`,
          informationUri: INFORMATION_URI,
          // Code-unit order, the same on every machine and locale.
          rules: [...ruleIds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map((id) => ({ id })),
        },
      },
      results,
    }],
  };
  return `${JSON.stringify(log, null, 2)}\n`;
}

// ── JUnit XML ────────────────────────────────────────────────────────────────

const escapeXml = (s: string): string => s
  // Characters XML 1.0 cannot carry at all are dropped.
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&apos;');

const describe = (f: Finding): string => `${f.line === undefined ? '' : `line ${f.line}: `}${f.ruleId ? `[${f.ruleId}] ` : ''}${f.message}`;

/**
 * A JUnit XML report: one test case per item — a file, or a suite case for
 * `test` — failed by any error or warning finding, and in error when the item
 * could not be checked. Notes go to the case's `system-out`.
 */
export function renderJunit(items: CheckedItem[], command: string): string {
  const name = escapeXml(`jstk ${command}`);
  const failures = items.filter((i) => i.error === undefined && failing(i).length > 0).length;
  const errors = items.filter((i) => i.error !== undefined).length;
  const cases = items.map((item) => {
    const attrs = `name="${escapeXml(item.name ?? item.file)}" classname="${escapeXml(item.file)}"`;
    const body: string[] = [];
    if (item.error !== undefined) {
      body.push(`      <error message="${escapeXml(item.error)}"/>`);
    }
    const failed = failing(item);
    if (failed.length) {
      const message = `${failed.length} finding${failed.length === 1 ? '' : 's'}`;
      body.push(`      <failure message="${message}">${escapeXml(failed.map(describe).join('\n'))}</failure>`);
    }
    const notes = item.findings.filter((f) => f.level === 'note');
    if (notes.length) {
      body.push(`      <system-out>${escapeXml(notes.map(describe).join('\n'))}</system-out>`);
    }
    return body.length ? `    <testcase ${attrs}>\n${body.join('\n')}\n    </testcase>` : `    <testcase ${attrs}/>`;
  });
  const counts = `tests="${items.length}" failures="${failures}" errors="${errors}"`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="${name}" ${counts}>`,
    `  <testsuite name="${name}" ${counts}>`,
    ...cases,
    '  </testsuite>',
    '</testsuites>',
    '',
  ].join('\n');
}
