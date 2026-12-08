// F27 — the `jstk` command line: argument parsing, usage text and routing, and
// nothing else (F27-NFR-04). Each subcommand maps its argv onto a typed request
// and hands it to the headless toolkit (`src/toolkit/commands.ts`), which every
// other front end shares; all I/O is injected via `CliIO`, so every branch is
// unit-testable on in-memory input (F27-NFR-02) and nothing here imports
// `vscode` (F27-NFR-01).
import * as toolkit from '../toolkit/commands';
import { TARGET_DRAFTS } from '../toolkit/commands';
import { EXIT, out, err, type ToolkitIO, type CommandResult } from '../toolkit/io';
import { TARGET_LANGUAGES } from '../core/typeGenerator';
import type { TargetDraft } from '../core/draftMigration';
import { REPORT_FORMATS, isReportFormat, type ReportFormat } from '../toolkit/reportFormats';

export { EXIT };
export type CliResult = CommandResult;

/** The toolkit's I/O port, plus what only the command line reports. */
export interface CliIO extends ToolkitIO {
  /** The CLI package version, for `--version`. */
  version: string;
}

const USAGE = [
  'jstk (json-schema-toolkit) — schema validation, linting, diff, bundling & migration',
  '',
  'Usage: jstk <command> [options]',
  '',
  'Commands:',
  '  validate <data-file...> --schema <schema> Validate data files or globs against a schema (path or URL)',
  '  validate <dir> --workspace               Validate every inline-$schema file under a dir',
  '  lint <schema-file...>                     Report schema-quality findings for files or globs',
  '  diff <old-schema> <new-schema>            Show changes between two schemas',
  '      [--check] [--strict]                  …and gate on backward-compatibility',
  '      [--deep]                              …comparing what external $refs point at',
  '  bundle <schema-file> [--dereference]      Produce one self-contained schema',
  '  migrate <schema-file> --to <draft>        Convert to 2020-12 | 2019-09 | draft-07',
  '  infer <data-file> [--to <draft>] [--plain] Infer a schema from data (default 2020-12)',
  '  sample <schema-file> [--invalid]          Generate a valid sample, or invalid cases as a test suite',
  '  types <schema-file> [--lang <id>]         Generate typed code (default typescript)',
  '  coverage <data-file...> --schema <schema> Report schema coverage from one or more data files',
  '  graph <schema-file> [--svg]               Print the $ref dependency graph',
  '  test <suite-file...>                      Run *.schema.test.json suites',
  '  mcp                                       Serve the tool surface over MCP (stdio)',
  '      [--root <dir>]... [--no-network]      …confined to these dirs, or kept off the network',
  '',
  'Global options:',
  '  --json        Machine-readable output',
  '  --format <f>  validate, lint, diff --check, test: text | json | github | sarif | junit',
  '  Globs (*, **, ?, {a,b}) are expanded by jstk itself: quote them.',
  '  -h, --help    Show this help',
  '  -v, --version Show version',
  '',
  'Exit codes: 0 ok · 1 finding/incompatible · 2 strict-unknown · 64 usage · 65 data',
].join('\n');

// ── Argument parsing ─────────────────────────────────────────────────────────

interface ParsedArgs {
  positionals: string[];
  values: Record<string, string>;
  flags: Set<string>;
  /** Options this command does not accept, as typed (F27-FR-19). */
  unknown: string[];
  /** `-h` / `--help` was given after the command (F27-FR-19). */
  help: boolean;
}

/** Flags that take a value (`--schema x` or `--schema=x`); all others boolean. */
const VALUE_FLAGS = new Set(['schema', 'to', 'lang', 'format']);

function parseArgs(argv: string[], accepted: readonly string[]): ParsedArgs {
  const positionals: string[] = [];
  const values: Record<string, string> = {};
  const flags = new Set<string>();
  const unknown: string[] = [];
  const allowed = new Set([...accepted, 'json']);
  let help = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') { help = true; continue; }
    if (arg === '--') { positionals.push(...argv.slice(i + 1)); break; }
    if (!arg.startsWith('-') || arg === '-') { positionals.push(arg); continue; }
    if (!arg.startsWith('--')) { unknown.push(arg); continue; }
    const body = arg.slice(2);
    const eq = body.indexOf('=');
    const name = eq === -1 ? body : body.slice(0, eq);
    if (!allowed.has(name)) {
      unknown.push(eq === -1 ? arg : `--${name}`);
      continue;
    }
    if (VALUE_FLAGS.has(name)) {
      values[name] = eq === -1 ? (argv[++i] ?? '') : body.slice(eq + 1);
    } else {
      flags.add(name);
    }
  }
  return { positionals, values, flags, unknown, help };
}

// ── Subcommands ──────────────────────────────────────────────────────────────

/** One subcommand: the options it accepts and how its argv becomes a request. */
interface Subcommand {
  /** Accepted `--options` (F27-FR-19); `--json` is accepted by all. */
  options: readonly string[];
  run(args: ParsedArgs, io: CliIO): CommandResult | Promise<CommandResult>;
}

function usageError(message: string): CommandResult {
  return err(`${message}\n\n${USAGE}\n`, EXIT.usage);
}

/**
 * F27-FR-22 — the report format: `--format`, with `--json` its alias for
 * `json`. An unknown format, or `--json` beside another format, is a usage error.
 */
function reportFormat(args: ParsedArgs, command: string): ReportFormat | CommandResult {
  const value = args.values.format;
  const json = args.flags.has('json');
  if (value === undefined) { return json ? 'json' : 'text'; }
  if (!isReportFormat(value)) {
    return usageError(`${command}'s --format must be one of <${REPORT_FORMATS.join(' | ')}>.`);
  }
  if (json && value !== 'json') { return usageError(`--json and --format ${value} disagree: use one.`); }
  return value;
}

const isTargetDraft = (value: string | undefined): value is TargetDraft =>
  TARGET_DRAFTS.includes(value as TargetDraft);

/**
 * The subcommand table: adding a command is one entry here plus its line in
 * `USAGE`. `mcp` is absent on purpose — the stdio loop lives in the binary
 * (F33-FR-13), which intercepts it before `runCli` is called.
 */
const SUBCOMMANDS: Record<string, Subcommand> = {
  validate: {
    options: ['schema', 'workspace', 'format'],
    run: (args, io) => {
      const format = reportFormat(args, 'validate');
      if (typeof format !== 'string') { return format; }
      const dataFiles = args.positionals;
      if (args.flags.has('workspace')) { return toolkit.validateWorkspace({ dir: dataFiles[0], format }, io); }
      const schema = args.values.schema;
      if (!dataFiles.length || !schema) { return usageError('validate requires one or more data files and --schema <schema>.'); }
      return toolkit.validateFiles({ dataFiles, schema, format, globs: true }, io);
    },
  },
  lint: {
    options: ['format'],
    run: (args, io) => {
      const format = reportFormat(args, 'lint');
      if (typeof format !== 'string') { return format; }
      const schemaFiles = args.positionals;
      if (!schemaFiles.length) { return usageError('lint requires one or more schema files.'); }
      return toolkit.lintFiles({ schemaFiles, format, globs: true }, io);
    },
  },
  diff: {
    options: ['check', 'strict', 'format', 'deep'],
    run: (args, io) => {
      const format = reportFormat(args, 'diff');
      if (typeof format !== 'string') { return format; }
      const [oldFile, newFile] = args.positionals;
      if (!oldFile || !newFile) { return usageError('diff requires two schema files.'); }
      const check = args.flags.has('check');
      if (!check && format !== 'text' && format !== 'json') {
        return usageError(`diff --format ${format} requires --check: only a compatibility check has findings.`);
      }
      return toolkit.diff({ oldFile, newFile, check, strict: args.flags.has('strict'), deep: args.flags.has('deep'), format }, io);
    },
  },
  bundle: {
    options: ['dereference'],
    run: (args, io) => {
      const [schemaFile] = args.positionals;
      if (!schemaFile) { return usageError('bundle requires a schema file.'); }
      return toolkit.bundle({ schemaFile, dereference: args.flags.has('dereference'), json: args.flags.has('json') }, io);
    },
  },
  migrate: {
    options: ['to'],
    run: (args, io) => {
      const [schemaFile] = args.positionals;
      const target = args.values.to;
      if (!schemaFile) { return usageError('migrate requires a schema file.'); }
      if (!isTargetDraft(target)) { return usageError(`migrate requires --to <${TARGET_DRAFTS.join(' | ')}>.`); }
      return toolkit.migrate({ schemaFile, target, json: args.flags.has('json') }, io);
    },
  },
  infer: {
    options: ['to', 'plain'],
    run: (args, io) => {
      const [dataFile] = args.positionals;
      if (!dataFile) { return usageError('infer requires a data file.'); }
      const target = args.values.to ?? '2020-12';
      if (!isTargetDraft(target)) { return usageError(`infer's --to must be one of <${TARGET_DRAFTS.join(' | ')}>.`); }
      return toolkit.infer({ dataFile, target, plain: args.flags.has('plain'), json: args.flags.has('json') }, io);
    },
  },
  sample: {
    options: ['invalid'],
    run: (args, io) => {
      const [schemaFile] = args.positionals;
      if (!schemaFile) { return usageError('sample requires a schema file.'); }
      return toolkit.sample({ schemaFile, invalid: args.flags.has('invalid'), json: args.flags.has('json') }, io);
    },
  },
  types: {
    options: ['lang'],
    run: (args, io) => {
      const [schemaFile] = args.positionals;
      if (!schemaFile) { return usageError('types requires a schema file.'); }
      const langId = args.values.lang ?? 'typescript';
      const target = TARGET_LANGUAGES.find((t) => t.id === langId);
      if (!target) {
        const ids = TARGET_LANGUAGES.map((t) => t.id).join(', ');
        return err(`Unknown --lang "${langId}". Supported: ${ids}.\n`, EXIT.usage);
      }
      return toolkit.types({ schemaFile, target, json: args.flags.has('json') }, io);
    },
  },
  coverage: {
    options: ['schema'],
    run: (args, io) => {
      const dataFiles = args.positionals;
      const schema = args.values.schema;
      if (!dataFiles.length || !schema) { return usageError('coverage requires one or more data files and --schema <schema>.'); }
      return toolkit.coverage({ dataFiles, schema, json: args.flags.has('json') }, io);
    },
  },
  graph: {
    options: ['svg'],
    run: (args, io) => {
      const [schemaFile] = args.positionals;
      if (!schemaFile) { return usageError('graph requires a schema file.'); }
      return toolkit.graph({ schemaFile, svg: args.flags.has('svg'), json: args.flags.has('json') }, io);
    },
  },
  test: {
    options: ['format'],
    run: (args, io) => {
      const format = reportFormat(args, 'test');
      if (typeof format !== 'string') { return format; }
      const suiteFiles = args.positionals;
      if (!suiteFiles.length) { return usageError('test requires one or more suite files.'); }
      return toolkit.test({ suiteFiles, format }, io);
    },
  },
};

// ── Router (F27-FR-02/03) ────────────────────────────────────────────────────

/** Route `argv` (already stripped of node + script) to a subcommand and return
 *  the streams + exit code. Pure: all effects happen through `io`. */
export async function runCli(argv: string[], io: CliIO): Promise<CliResult> {
  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    return out(`${USAGE}\n`);
  }
  if (command === '--version' || command === '-v') {
    return out(`${io.version}\n`);
  }
  if (command === 'mcp') {
    // Reaching here means the pure core was called directly (see SUBCOMMANDS).
    return err('mcp is a stdio server: launch it from an MCP client.\n', EXIT.usage);
  }
  const subcommand = Object.prototype.hasOwnProperty.call(SUBCOMMANDS, command) ? SUBCOMMANDS[command] : undefined;
  if (!subcommand) {
    return err(`Unknown command: ${command}\n\n${USAGE}\n`, EXIT.usage);
  }
  const args = parseArgs(rest, subcommand.options);
  // F27-FR-19 — `jstk <command> --help` is help, and an option the command
  // does not take is a usage error rather than silently ignored: a mistyped
  // `--strict` would otherwise turn a CI gate lenient without a word.
  if (args.help) { return out(`${USAGE}\n`); }
  if (args.unknown.length) {
    const list = args.unknown.join(', ');
    return err(`Unknown option${args.unknown.length === 1 ? '' : 's'} for ${command}: ${list}\n\n${USAGE}\n`, EXIT.usage);
  }
  return subcommand.run(args, io);
}
