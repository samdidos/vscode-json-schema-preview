// F20 — workspace validation, the pure part. Classification, data parsing,
// Ajv validation, error location, result aggregation, and the Markdown
// report are plain text/data functions with no VS Code dependency
// (F20-NFR-01); all I/O and UI live in WorkspaceValidateCommand.ts.

import * as YAML from 'yaml';
import { isYaml, isToml, stripJsoncComments, parseJsonl, parseToml, jsonlRecordSpans } from './languages';
import { compileSchemaCached, type CompileOptions } from './ajvFactory';
import { parseJsonPointer, locatePointerTarget, isMetaSchemaUri, stripBom, type SourceSpan } from './schemaPointer';
import { locateTomlPath } from './tomlLocator';

/** Files above this size are skipped with a note (F20-FR-03). */
export const MAX_FILE_BYTES = 1024 * 1024;
/** Default scan cap when the setting is missing/invalid (F20-FR-03). */
export const DEFAULT_MAX_FILES = 2000;

export interface ValidationIssue {
  message: string;
  /** 0-based line, when the issue could be located in the file. */
  line?: number;
}

type FileStatus = 'valid' | 'errors' | 'binding-failed' | 'lint-findings' | 'clean-schema';

export interface FileResult {
  /** Workspace-relative path used for grouping and the report. */
  relPath: string;
  /** Workspace folder name the file belongs to ('' for single-root). */
  folder: string;
  kind: 'data' | 'schema' | 'suite';
  status: FileStatus;
  /** The schema reference a data file was validated against. */
  schemaRef?: string;
  issues: ValidationIssue[];
}

export interface RunMeta {
  truncated: boolean;
  maxFiles: number;
  untrusted: boolean;
  skippedLarge: number;
}

// ── Classification ───────────────────────────────────────────────────────────

/** Language id for a data/schema file path, by extension. */
export function languageIdForPath(fsPath: string): string | undefined {
  const ext = /\.([a-z0-9]+)$/i.exec(fsPath)?.[1]?.toLowerCase();
  switch (ext) {
    case 'json': return 'json';
    case 'jsonc': return 'jsonc';
    case 'jsonl': return 'jsonl';
    case 'yaml': case 'yml': return 'yaml';
    case 'toml': return 'toml';
    default: return undefined;
  }
}

/** True when a `$schema` value names a JSON Schema meta-schema — such a file
 *  is a schema to lint, not a data file bound to a schema (F20-FR-02). */
export function isMetaSchemaRef(ref: string): boolean {
  return isMetaSchemaUri(ref);
}

const SCHEMA_VALUE = /"?\$schema"?\s*:\s*["']?([^"'\s,}]+)/;
const SCHEMA_FILE_NAME = /\.schema\.(json|ya?ml)$/i;

/**
 * Whether a workspace file is a schema to offer — as a `$ref` target
 * (F13-FR-15) or in the bind picker (F04-FR-01): named `*.schema.json|yaml|yml`, or declaring a JSON Schema
 * meta-schema as its `$schema`. A data file whose `$schema` names the schema
 * it conforms to is not one.
 */
export function isSchemaFileCandidate(fileName: string, text: string): boolean {
  if (SCHEMA_FILE_NAME.test(fileName)) { return true; }
  const declared = SCHEMA_VALUE.exec(text)?.[1];
  return declared !== undefined && isMetaSchemaRef(declared);
}

// ── Data parsing & validation (the pure core of the F03 pipeline) ────────────

/** Parse data text into the instance(s) to validate, by language (F03). A
 *  YAML stream of several `---`-separated documents is one instance per
 *  document (F03-FR-21), like a JSONL file's records.
 *  Throws with a descriptive message on unparsable input. */
export function parseDataText(source: string, languageId: string): unknown[] {
  const text = stripBom(source);
  if (isYaml(languageId)) { return parseYamlDocuments(text); }
  if (isToml(languageId)) { return [parseToml(text)]; }
  if (languageId === 'jsonl') { return parseJsonl(text); }
  if (languageId === 'jsonc') { return [JSON.parse(stripJsoncComments(text))]; }
  return [JSON.parse(text)];
}

function parseYamlDocuments(text: string): unknown[] {
  const docs = YAML.parseAllDocuments(text);
  // A stream that is not a sequence of documents (only possible for exotic
  // input) is parsed the ordinary way, which raises the parser's own error.
  if (!Array.isArray(docs)) { return [YAML.parse(text)]; }
  if (docs.length <= 1) { return [YAML.parse(text)]; }
  return docs.map((doc, i) => {
    const error = doc.errors[0];
    if (error) { throw new Error(`document ${i + 1}: ${error.message}`); }
    return doc.toJS();
  });
}

/**
 * Source span of each document of a multi-document YAML stream, in order —
 * index `i` is index `i` of {@link parseDataText}'s result (F03-FR-21).
 * Empty for a single-document stream, whose errors locate against the
 * whole text.
 */
export function yamlDocumentSpans(text: string): Array<{ start: number; end: number }> {
  const docs = YAML.parseAllDocuments(text);
  if (!Array.isArray(docs) || docs.length <= 1) { return []; }
  return docs.map(doc => ({ start: doc.range[0], end: doc.range[2] }));
}

/** True when `items` came from a multi-document YAML stream (F03-FR-21). */
export function isMultiDocument(items: readonly unknown[], languageId: string): boolean {
  return isYaml(languageId) && items.length > 1;
}

/**
 * F03-FR-18 — the instance to validate: `data` itself, or, when it is the
 * document's first (normally only) instance and its root object carries a
 * string inline `$schema` binding, a shallow copy without that key. Removing
 * the key before validation (rather than filtering errors afterwards) means it
 * cannot fail a combinator branch, an `additionalProperties` subschema or a
 * property count either. The key is kept when the schema's root declares
 * (`properties`) or requires (`required`) `$schema`, so a schema that speaks
 * about the binding is still obeyed. JSONL records are data, never bindings.
 */
export function bindingFreeInstance(data: unknown, schema: unknown, index = 0, languageId = 'json'): unknown {
  if (index !== 0 || languageId === 'jsonl') { return data; }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) { return data; }
  if (typeof (data as Record<string, unknown>).$schema !== 'string') { return data; }
  if (schema !== null && typeof schema === 'object') {
    const root = schema as { properties?: unknown; required?: unknown };
    const declared = root.properties !== null && typeof root.properties === 'object'
      && Object.prototype.hasOwnProperty.call(root.properties, '$schema');
    const required = Array.isArray(root.required) && root.required.includes('$schema');
    if (declared || required) { return data; }
  }
  const { $schema: _binding, ...rest } = data as Record<string, unknown>;
  return rest;
}

/**
 * Validate parsed instances against a schema with the F03 Ajv pipeline
 * (draft-aware via `createAjv`, F03-FR-15). Returns one issue per Ajv error,
 * located best-effort in `text`. Throws when the schema does not compile.
 */
export function validateInstances(
  items: unknown[],
  schema: unknown,
  text: string,
  languageId = 'json',
  compile: CompileOptions = {},
): ValidationIssue[] {
  const validate = compileSchemaCached(schema, { allErrors: true, strict: false }, compile);
  const issues: ValidationIssue[] = [];
  const multi = isMultiDocument(items, languageId);
  for (const [index, item] of items.entries()) {
    const data = bindingFreeInstance(item, schema, index, languageId);
    if (validate(data)) { continue; }
    const record = languageId === 'jsonl' || multi ? index : undefined;
    for (const err of validate.errors ?? []) {
      const label = err.instancePath || '(root)';
      issues.push({
        message: `${label}: ${err.message ?? 'validation error'}`,
        line: locateInstancePath(text, err.instancePath ?? '', languageId, record),
      });
    }
  }
  return issues;
}

/**
 * Best-effort source span of an Ajv instance path — the single locator behind
 * both the editor diagnostics (F03) and the workspace report (F20). JSON,
 * JSONC, and YAML resolve the exact path through the document AST, so a key
 * name that appears more than once lands on the right occurrence, and TOML
 * resolves it through a positional scan of the document (F11-FR-20). A JSONL
 * error is located inside its own record's line when `record` — the index of
 * the failing record — is given (F21-FR-12), the record itself standing in for
 * a root path. Any path those cannot place falls back to a text scan for the
 * deepest locatable key. `undefined` for a root path or when nothing matches.
 */
export function locateInstanceSpan(text: string, languageId: string, instancePath: string, record?: number): SourceSpan | undefined {
  const segments = parseJsonPointer(instancePath);
  if (isYaml(languageId) && record !== undefined) {
    const doc = yamlDocumentSpans(text)[record];
    if (doc) {
      const inner = segments.length
        ? locatePointerTarget(text.slice(doc.start, doc.end), languageId, segments)
        : undefined;
      return inner ? { start: doc.start + inner.start, end: doc.start + inner.end } : { start: doc.start, end: doc.start };
    }
  }
  if (languageId === 'jsonl' && record !== undefined) {
    const line = jsonlRecordSpans(text)[record];
    if (!line) { return undefined; }
    const inner = segments.length
      ? locatePointerTarget(text.slice(line.start, line.end), 'json', segments)
      : undefined;
    return inner ? { start: line.start + inner.start, end: line.start + inner.end } : line;
  }
  if (!segments.length) { return undefined; }
  if (languageId === 'json' || languageId === 'jsonc' || isYaml(languageId)) {
    const span = locatePointerTarget(text, languageId, segments);
    if (span) { return span; }
  }
  if (isToml(languageId)) {
    const span = locateTomlPath(text, segments);
    if (span) { return span; }
  }
  for (let i = segments.length - 1; i >= 0; i--) {
    if (/^\d+$/.test(segments[i])) { continue; }
    const at = locateKeyIndex(text, segments[i]);
    if (at !== undefined) { return { start: at, end: at + segments[i].length }; }
  }
  return undefined;
}

/** 0-based line form of {@link locateInstanceSpan}, for the text-only report. */
export function locateInstancePath(text: string, instancePath: string, languageId = 'json', record?: number): number | undefined {
  const span = locateInstanceSpan(text, languageId, instancePath, record);
  return span ? lineAt(text, span.start) : undefined;
}

/** 0-based line containing text offset `index`. */
export function lineAt(text: string, index: number): number {
  return (text.slice(0, index).match(/\n/g) ?? []).length;
}

/** 0-based line of the first match of a *fixed* regex literal in `text`.
 *  Only ever pass a static pattern here — never one built from data-file
 *  content, which `locateKeyLine` below handles without a RegExp. */
export function lineOfMatch(text: string, pattern: RegExp): number | undefined {
  const match = pattern.exec(text);
  return match ? lineAt(text, match.index) : undefined;
}

/**
 * Best-effort text offset of a key token: `key` optionally double-quoted,
 * followed by optional spaces/tabs and `:` (JSON/YAML) or `=` (TOML). A
 * literal substring scan — `key` comes from the data file being validated,
 * so it is never used to build a RegExp (a hand-escaped string is not a
 * sanitizer a static analyzer can recognize as safe).
 */
function locateKeyIndex(text: string, key: string): number | undefined {
  if (!key) { return undefined; }
  for (let i = 0; i + key.length <= text.length; i++) {
    if (!text.startsWith(key, i)) { continue; }
    let j = i + key.length;
    if (text[j] === '"') { j++; }
    while (text[j] === ' ' || text[j] === '\t') { j++; }
    if (text[j] === ':' || text[j] === '=') { return i; }
  }
  return undefined;
}

// ── Aggregation & report (F20-FR-06/07) ──────────────────────────────────────

export interface RunSummary {
  filesChecked: number;
  valid: number;
  withErrors: number;
  schemasLinted: number;
  bindingsFailed: number;
  /** Schema test suites run (F20-FR-09). */
  suitesRun: number;
  /** Individual cases that failed across those suites. */
  casesFailed: number;
}

export function summarize(results: FileResult[]): RunSummary {
  const data = results.filter(r => r.kind === 'data');
  const suites = results.filter(r => r.kind === 'suite');
  return {
    filesChecked: data.length,
    valid: data.filter(r => r.status === 'valid').length,
    withErrors: data.filter(r => r.status === 'errors').length,
    schemasLinted: results.filter(r => r.kind === 'schema').length,
    bindingsFailed: data.filter(r => r.status === 'binding-failed').length,
    suitesRun: suites.length,
    casesFailed: suites.reduce((total, r) => total + r.issues.length, 0),
  };
}

/** One-line human summary for the finish notification (F20-FR-06). */
export function summaryLine(summary: RunSummary, meta: RunMeta): string {
  const parts = [
    `${summary.filesChecked} file${summary.filesChecked === 1 ? '' : 's'} checked`,
    `${summary.valid} valid`,
    `${summary.withErrors} with errors`,
    `${summary.schemasLinted} schema${summary.schemasLinted === 1 ? '' : 's'} linted`,
    `${summary.bindingsFailed} binding${summary.bindingsFailed === 1 ? '' : 's'} failed`,
  ];
  // Suites only earn a place in the line when the workspace has any, so a repo
  // that uses no schema tests reads exactly as it did before (F20-FR-09).
  if (summary.suitesRun > 0) {
    parts.push(
      `${summary.suitesRun} test suite${summary.suitesRun === 1 ? '' : 's'} run`,
      `${summary.casesFailed} case${summary.casesFailed === 1 ? '' : 's'} failed`,
    );
  }
  let line = `Workspace validation: ${parts.join(', ')}.`;
  if (meta.truncated) { line += ` Scan capped at ${meta.maxFiles} files.`; }
  if (meta.untrusted) { line += ' Untrusted workspace: remote schemas served from the local cache only.'; }
  return line;
}

const STATUS_LABEL: Record<FileStatus, string> = {
  'valid': '✅ valid',
  'errors': '❌ errors',
  'binding-failed': '⚠️ binding failed',
  'lint-findings': '💡 lint findings',
  'clean-schema': '✅ clean',
};

/**
 * Markdown report grouped by workspace folder (F20-FR-07): per-file status
 * with error lines, folder counts, and truncation/trust notes — ready to
 * paste into a PR comment.
 */
export function renderMarkdownReport(results: FileResult[], meta: RunMeta): string {
  const summary = summarize(results);
  const lines: string[] = ['## Workspace validation report', ''];
  lines.push(
    `**${summary.filesChecked}** data file(s) checked — ` +
    `**${summary.valid}** valid, **${summary.withErrors}** with errors, ` +
    `**${summary.bindingsFailed}** binding failure(s); ` +
    `**${summary.schemasLinted}** schema(s) linted.`,
  );
  if (summary.suitesRun > 0) {
    lines.push(
      '',
      `**${summary.suitesRun}** schema test suite(s) run — **${summary.casesFailed}** case(s) failed.`,
    );
  }
  if (meta.truncated) { lines.push('', `> ⚠️ Scan capped at ${meta.maxFiles} files — results are partial.`); }
  if (meta.skippedLarge > 0) { lines.push('', `> ${meta.skippedLarge} file(s) over 1 MiB skipped.`); }
  if (meta.untrusted) { lines.push('', '> Untrusted workspace: remote schemas were served from the local cache only.'); }

  const byFolder = new Map<string, FileResult[]>();
  for (const r of results) {
    const list = byFolder.get(r.folder) ?? [];
    list.push(r);
    byFolder.set(r.folder, list);
  }
  for (const [folder, group] of [...byFolder.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    lines.push('', `### ${folder || 'Workspace'} (${group.length} file(s))`, '');
    for (const r of [...group].sort((a, b) => a.relPath.localeCompare(b.relPath))) {
      const against = r.schemaRef ? ` — \`${r.schemaRef}\`` : '';
      lines.push(`- ${STATUS_LABEL[r.status]} \`${r.relPath}\`${against}`);
      for (const issue of r.issues) {
        const at = issue.line !== undefined ? `line ${issue.line + 1}: ` : '';
        lines.push(`  - ${at}${issue.message}`);
      }
    }
  }
  return `${lines.join('\n')}\n`;
}
