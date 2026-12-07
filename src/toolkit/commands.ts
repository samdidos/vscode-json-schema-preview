// F27-NFR-04 — the headless toolkit: every operation the project offers outside
// the editor's own UI, as a typed request plus injected I/O (`ToolkitIO`) in, a
// report and an outcome code out. This is the layer the front ends share — the
// `jstk` argv parser (`src/cli/cli.ts`), the MCP server and the editor's
// language-model tools (through `src/toolkit/agentTools.ts`) — so each of them maps its
// own input onto a request and none of them goes through another.
//
// Nothing here knows about argv, usage text, JSON-RPC or `vscode`, and no schema
// logic lives here either (F27-FR-01): each operation loads its documents
// through `io`, delegates to the pure engine modules, and renders the result.
import * as path from 'path';
import { createSchema } from 'genson-js';
import {
  parseDataText, validateInstances, languageIdForPath, lineAt,
  isMetaSchemaRef, renderMarkdownReport,
  type FileResult, type RunMeta,
} from '../core/workspaceValidation';
import { parseSchemaText, parseRef, parseJsonPointer, resolvePointer } from '../core/schemaPointer';
import { languageForSchemaSource } from '../core/languages';
import { lintSchema } from '../core/schemaLinter';
import { needsMetaSchema, declaredKeywords } from '../core/dialects';
import { diffSchemas, summarise, renderReport, type DiffEntry } from '../core/schemaDiff';
import { deepDiffSchemas } from '../core/deepDiff';
import { compatibilityVerdict, verdictExitCode, renderCompatReport } from '../core/schemaCompat';
import { bundleSchema, dereferenceSchema, type DocResolver, type ResolvedDoc } from '../core/schemaBundler';
import { createRefResolver, isRemoteUrl } from '../core/refTargets';
import { migrateSchema, META_SCHEMA, type TargetDraft } from '../core/draftMigration';
import { generateAndValidate } from '../core/sampleDataGenerator';
import { generateNegatives, negativeSuite } from '../core/negativeSamples';
import { computeCoverage, renderCoverageReport } from '../core/schemaCoverage';
import { generateCode, type TargetLanguage } from '../core/typeGenerator';
import { buildRefGraph, detectCycle, summarizeGraph, renderAdjacencyList, layoutGraph, renderGraphSvg } from '../core/refGraph';
import {
  parseTestSuite, runTestSuite, renderSuiteReport,
  type SuiteResult, type SuiteProblem, type CaseResult,
} from '../core/schemaTests';
import { enrichInferredSchema } from '../core/inferenceEnrich';
import { inlineSchemaReference } from '../core/inlineSchema';
import { resolveWithin, outsideRootMessage } from '../core/pathSafety';
import { byCodeUnit } from '../core/compare';
import { loadExternalRefs, fileUri, type DocumentLoader } from '../core/externalRefs';
import type { CompileOptions } from '../core/ajvFactory';
import { fileURLToPath } from 'url';
import { EXIT, out, err, jsonOut, type ToolkitIO, type CommandResult } from './io';
import { isGlob, splitGlobBase, globToRegExp } from '../core/glob';
import {
  renderGithub, renderSarif, renderJunit,
  type ReportFormat, type CheckedItem, type Finding,
} from './reportFormats';

/** The drafts `migrate` and `infer` can target. */
export const TARGET_DRAFTS: readonly TargetDraft[] = ['2020-12', '2019-09', 'draft-07'];

/** Present on every request: emit the machine-readable payload instead of the report. */
interface Output {
  json?: boolean;
}

/** Present on the checking requests (F27-FR-22): the report format. `json`
 *  is the same as `json: true`; without either the report is `text`. */
interface Formatted extends Output {
  format?: ReportFormat;
}

const formatOf = (request: Formatted): ReportFormat => request.format ?? (request.json ? 'json' : 'text');

/** How severe an exit code is, so several files exit with the worst (F27-FR-21). */
function severity(code: number): number {
  switch (code) {
    case EXIT.ok: return 0;
    case EXIT.finding: return 1;
    case EXIT.unknown: return 2;
    case EXIT.data: return 3;
    default: return 4;
  }
}

const worst = (codes: number[]): number => codes.reduce((a, b) => (severity(b) > severity(a) ? b : a), EXIT.ok);

/** A report in one of the CI formats, for items a command checked (F27-FR-22). */
function ciReport(format: 'github' | 'sarif' | 'junit', items: CheckedItem[], command: string, code: number, stderr = ''): CommandResult {
  const stdout = format === 'github' ? renderGithub(items)
    : format === 'sarif' ? renderSarif(items, command)
      : renderJunit(items, command);
  return out(stdout, code, stderr);
}

/** What checking one file produced, in every form a format needs. */
interface FileCheck {
  item: CheckedItem;
  code: number;
  /** The text report (stdout) — or, for a file that could not be checked, the stderr message. */
  text: string;
  /** The JSON payload for the file, without `exitCode`. */
  payload: object;
}

/**
 * Report several checked files (F27-FR-21/22). One file reports exactly as it
 * always has; several report each file, then one summary, and exit with the
 * most severe outcome. A file that could not be checked prints to stderr
 * (F27-FR-10) whatever the format.
 */
function reportChecks(checks: FileCheck[], format: ReportFormat, command: string): CommandResult {
  const code = worst(checks.map((c) => c.code));
  const failedChecks = checks.filter((c) => c.item.error !== undefined);
  const stderr = failedChecks.map((c) => c.text).join('');
  if (format === 'github' || format === 'sarif' || format === 'junit') {
    return ciReport(format, checks.map((c) => c.item), command, code, stderr);
  }
  if (checks.length === 1) {
    const [only] = checks;
    if (only.item.error !== undefined) { return err(only.text, only.code); }
    return format === 'json' ? jsonOut(only.payload, only.code) : out(only.text, only.code);
  }
  const unreadable = failedChecks.length;
  const withFindings = checks.filter((c) => c.item.error === undefined && c.code !== EXIT.ok).length;
  const passed = checks.length - unreadable - withFindings;
  if (format === 'json') {
    return jsonOut({
      files: checks.map((c) => (c.item.error !== undefined
        ? { file: c.item.file, error: c.item.error }
        : { file: c.item.file, ...c.payload })),
      summary: { files: checks.length, passed, withFindings, unreadable },
    }, code);
  }
  const summary = `${checks.length} files: ${passed} passed, ${withFindings} with findings`
    + `${unreadable ? `, ${unreadable} could not be checked` : ''}.\n`;
  return out(`${checks.filter((c) => c.item.error === undefined).map((c) => c.text).join('')}\n${summary}`, code, stderr);
}

/**
 * How a text report names each file (F27-FR-21): one file by its base name, as
 * before; several by the path as given or matched, since `config/a.json` and
 * `config/sub/a.json` share a base name.
 */
function fileLabel(files: string[]): (file: string) => string {
  return files.length > 1 ? (file) => file.split(path.sep).join('/') : (file) => path.basename(file);
}

/** A file that could not be read or parsed, as a check (F27-FR-10). */
function unreadableCheck(file: string, message: string): FileCheck {
  return { item: { file, findings: [], error: message.trimEnd() }, code: EXIT.data, text: message, payload: {} };
}

/**
 * F27-FR-21 — expand file arguments: a glob pattern (`*`, `**`, `?`, `{a,b}`)
 * is matched by the toolkit over the directory walk every front end shares
 * (F27-FR-15), so a quoted pattern means the same on every platform; a plain
 * path is kept as given. Matches are sorted and de-duplicated. A pattern that
 * matches nothing is a usage error.
 */
function expandFileArgs(args: string[], io: ToolkitIO): { files: string[] } | { fail: CommandResult } {
  const files: string[] = [];
  const seen = new Set<string>();
  const add = (file: string): void => {
    const key = path.resolve(io.cwd, file);
    if (!seen.has(key)) { seen.add(key); files.push(file); }
  };
  for (const arg of args) {
    if (!isGlob(arg)) { add(arg); continue; }
    const pattern = arg.replace(/\\/g, '/').replace(/^\.\//, '');
    const { base, rest } = splitGlobBase(pattern);
    const matcher = globToRegExp(rest);
    const baseAbs = path.resolve(io.cwd, base);
    const matches = io.walk(baseAbs)
      .map((abs) => path.relative(baseAbs, abs).split(path.sep).join('/'))
      .filter((rel) => matcher.test(rel))
      .map((rel) => (base === '.' ? rel : `${base.replace(/\/$/, '')}/${rel}`))
      .sort(byCodeUnit);
    if (!matches.length) { return { fail: err(`No file matches ${arg}.\n`, EXIT.usage) }; }
    matches.forEach(add);
  }
  return { files };
}

// ── Shared file loading ──────────────────────────────────────────────────────

const isRemote = isRemoteUrl;

/** Reads an external `$ref` target for the validator (F03-FR-19): a `file:`
 *  URI from disk, an `http(s)` one over the network. */
function refLoader(io: ToolkitIO): DocumentLoader {
  return async (uri: string) => {
    const source = uri.startsWith('file:') ? fileURLToPath(uri) : uri;
    if (!isRemote(source) && source === uri) { throw new Error('unsupported reference scheme'); }
    const text = isRemote(source) ? await io.fetchText(source) : io.readFile(source);
    const parsed = parseSchemaText(text, languageForSchemaSource(source));
    if (parsed === undefined) { throw new Error('does not parse'); }
    return parsed;
  };
}

/**
 * The base URI and external documents `schema` (read from `source`) needs
 * (F03-FR-19), and the F03-FR-24 notice when its custom meta-schema could not
 * be loaded.
 */
async function compileOptions(io: ToolkitIO, schema: unknown, source: string): Promise<CompileOptions & { notice?: string }> {
  const baseUri = isRemote(source) ? source : fileUri(source);
  const { documents, metaSchemaNotice } = await loadExternalRefs(schema, baseUri, refLoader(io));
  return { baseUri, externals: documents, notice: metaSchemaNotice };
}

/** Prefix a result's stderr with a notice, said once for the whole run (F03-FR-24). */
function withNotice(result: CommandResult, notice: string | undefined): CommandResult {
  return notice ? { ...result, stderr: `${notice}\n${result.stderr}` } : result;
}

/** Read + parse a schema from a path or an `http(s)` URL (F27-FR-04), or a data-error result. */
async function loadSchemaSource(io: ToolkitIO, ref: string): Promise<{ schema: unknown; source: string } | { fail: CommandResult }> {
  if (!isRemote(ref)) {
    const loaded = loadSchema(io, ref);
    return 'fail' in loaded ? loaded : { schema: loaded.schema, source: path.resolve(io.cwd, ref) };
  }
  let text: string;
  try {
    text = await io.fetchText(ref);
  } catch (e) {
    return { fail: err(`Cannot fetch schema ${ref}: ${(e as Error).message}\n`, EXIT.data) };
  }
  const schema = parseSchemaText(text, languageForSchemaSource(ref));
  if (schema === undefined) { return { fail: err(`Cannot parse schema: ${ref}\n`, EXIT.data) }; }
  return { schema, source: ref };
}

/** Read + parse a schema file into a plain value, or a data-error result. */
function loadSchema(io: ToolkitIO, file: string): { schema: unknown } | { fail: CommandResult } {
  const abs = path.resolve(io.cwd, file);
  let text: string;
  try {
    text = io.readFile(abs);
  } catch {
    return { fail: err(`Cannot read file: ${file}\n`, EXIT.data) };
  }
  const schema = parseSchemaText(text, languageForSchemaSource(abs));
  if (schema === undefined) {
    return { fail: err(`Cannot parse schema: ${file}\n`, EXIT.data) };
  }
  return { schema };
}

// ── validate (F27-FR-04) ─────────────────────────────────────────────────────

export interface ValidateRequest extends Formatted {
  dataFile: string;
  /** The schema to validate against: a path, or an `http(s)` URL. */
  schema: string;
}

/** Present on the multi-file requests (F27-FR-21). */
interface FileList {
  /** Expand glob patterns among the file arguments. Only the command line
   *  sets it: a tool argument is a file name, never syntax (F33-FR-19). */
  globs?: boolean;
}

export interface ValidateFilesRequest extends Formatted, FileList {
  /** Data files, and glob patterns when `globs` (F27-FR-21). */
  dataFiles: string[];
  /** The schema to validate against: a path, or an `http(s)` URL. */
  schema: string;
}

export function validate(request: ValidateRequest, io: ToolkitIO): Promise<CommandResult> {
  const { dataFile, ...rest } = request;
  return validateFiles({ ...rest, dataFiles: [dataFile] }, io);
}

/** Validate each data file (and each glob's matches) against one schema (F27-FR-04/21). */
export async function validateFiles(request: ValidateFilesRequest, io: ToolkitIO): Promise<CommandResult> {
  const { schema: schemaFile } = request;
  const expanded = request.globs ? expandFileArgs(request.dataFiles, io) : { files: request.dataFiles };
  if ('fail' in expanded) { return expanded.fail; }
  const loaded = await loadSchemaSource(io, schemaFile);
  if ('fail' in loaded) { return loaded.fail; }
  const { notice, ...compile } = await compileOptions(io, loaded.schema, loaded.source);
  const label = fileLabel(expanded.files);
  const checks = expanded.files.map((dataFile) => checkDataFile(io, dataFile, schemaFile, loaded.schema, compile, label(dataFile)));
  return withNotice(reportChecks(checks, formatOf(request), 'validate'), notice);
}

function checkDataFile(
  io: ToolkitIO, dataFile: string, schemaFile: string, schema: unknown, compile: CompileOptions, name: string,
): FileCheck {
  const dataAbs = path.resolve(io.cwd, dataFile);
  let dataText: string;
  try {
    dataText = io.readFile(dataAbs);
  } catch {
    return unreadableCheck(dataFile, `Cannot read file: ${dataFile}\n`);
  }
  const languageId = languageIdForPath(dataAbs) ?? 'json';
  let issues;
  try {
    const items = parseDataText(dataText, languageId);
    issues = validateInstances(items, schema, dataText, languageId, compile);
  } catch (e) {
    return unreadableCheck(dataFile, `Cannot validate ${dataFile}: ${(e as Error).message}\n`);
  }

  const code = issues.length ? EXIT.finding : EXIT.ok;
  const findings: Finding[] = issues.map((i) => ({
    message: i.message, level: 'error', ruleId: 'validation-error', ...(i.line === undefined ? {} : { line: i.line + 1 }),
  }));
  const payload = {
    valid: issues.length === 0,
    issues: issues.map((i) => ({ message: i.message, line: i.line === undefined ? null : i.line + 1 })),
  };
  let text: string;
  if (!issues.length) {
    text = `✓ ${name} is valid against ${path.basename(schemaFile)}.\n`;
  } else {
    const lines = issues.map((i) => {
      const at = i.line === undefined ? '' : `line ${i.line + 1}: `;
      return `  ${at}${i.message}`;
    });
    text = `✗ ${issues.length} validation error${issues.length === 1 ? '' : 's'} in ${name}:\n${lines.join('\n')}\n`;
  }
  return { item: { file: dataFile, findings }, code, text, payload };
}

// ── lint (F27-FR-05) ─────────────────────────────────────────────────────────

export interface LintRequest extends Formatted {
  schemaFile: string;
}

export interface LintFilesRequest extends Formatted, FileList {
  /** Schema files, and glob patterns when `globs` (F27-FR-21). */
  schemaFiles: string[];
}

export function lint(request: LintRequest, io: ToolkitIO): CommandResult {
  const { schemaFile, ...rest } = request;
  return lintFiles({ ...rest, schemaFiles: [schemaFile] }, io);
}

/** Lint each schema file (and each glob's matches) (F27-FR-05/21). */
export function lintFiles(request: LintFilesRequest, io: ToolkitIO): CommandResult {
  const expanded = request.globs ? expandFileArgs(request.schemaFiles, io) : { files: request.schemaFiles };
  if ('fail' in expanded) { return expanded.fail; }
  const label = fileLabel(expanded.files);
  return reportChecks(expanded.files.map((file) => checkSchemaQuality(io, file, label(file))), formatOf(request), 'lint');
}

const LINT_LEVEL = { error: 'error', warning: 'warning', info: 'note' } as const;

/**
 * Whether a read failed because the file does not exist: no error code, or
 * ENOENT / ENOTDIR. Any other code (EACCES, a refusal) means it could not be checked.
 */
function isMissingFile(e: unknown): boolean {
  const code = (e as NodeJS.ErrnoException | undefined)?.code;
  return code === undefined || code === 'ENOENT' || code === 'ENOTDIR';
}

/**
 * F17-FR-22 — the keywords a schema's custom meta-schema declares, when that
 * meta-schema (and those it extends) is a local file. Lint never fetches, so a
 * remote meta-schema contributes nothing.
 */
function localDialectKeywords(io: ToolkitIO, text: string, languageId: string, abs: string): ReadonlySet<string> | undefined {
  const schema = parseSchemaText(text, languageId);
  const dollar = schema && typeof schema === 'object' ? (schema as Record<string, unknown>).$schema : undefined;
  if (typeof dollar !== 'string' || !needsMetaSchema(dollar)) { return undefined; }
  const read = (uri: string): unknown => {
    if (!uri.startsWith('file:')) { return undefined; }
    const file = fileURLToPath(uri);
    try { return parseSchemaText(io.readFile(file), languageForSchemaSource(file)); } catch { return undefined; }
  };
  let metaUri: string;
  try { metaUri = new URL(dollar, fileUri(abs)).href.replace(/#.*$/, ''); } catch { return undefined; }
  const meta = read(metaUri);
  return meta === undefined ? undefined : declaredKeywords(metaUri, meta, read);
}

function checkSchemaQuality(io: ToolkitIO, schemaFile: string, name: string): FileCheck {
  const abs = path.resolve(io.cwd, schemaFile);
  let text: string;
  try {
    text = io.readFile(abs);
  } catch {
    return unreadableCheck(schemaFile, `Cannot read file: ${schemaFile}\n`);
  }
  const languageId = languageForSchemaSource(abs);
  const dir = path.dirname(abs);
  // F17-FR-17 — only a file that is not there is missing; one the reader
  // refuses (an MCP root boundary, F33-FR-20) is not reported.
  const fileExists = (ref: string): boolean => {
    try { io.readFile(path.resolve(dir, ref)); return true; } catch (e) { return !isMissingFile(e); }
  };
  const found = lintSchema(text, languageId, { fileExists, declaredKeywords: localDialectKeywords(io, text, languageId, abs) })
    .map((f) => ({ ...f, line: lineAt(text, f.offset) + 1 }))
    .sort((a, b) => a.offset - b.offset);

  const hasWarning = found.some((f) => f.defaultSeverity === 'warning' || f.defaultSeverity === 'error');
  const code = hasWarning ? EXIT.finding : EXIT.ok;
  const findings: Finding[] = found.map((f) => ({
    message: f.message, line: f.line, ruleId: f.ruleId,
    level: LINT_LEVEL[f.defaultSeverity as keyof typeof LINT_LEVEL] ?? 'warning',
  }));
  const payload = {
    findings: found.map((f) => ({ ruleId: f.ruleId, message: f.message, line: f.line, severity: f.defaultSeverity })),
  };
  const report = found.length
    ? `${name}: ${found.length} finding(s)\n${found.map((f) => `  line ${f.line} [${f.ruleId}] ${f.message}`).join('\n')}\n`
    : `✓ ${name}: no schema-quality findings.\n`;
  return { item: { file: schemaFile, findings }, code, text: report, payload };
}

/**
 * F16-FR-14..16 — `sample --invalid`: negative cases as an F29 suite on stdout
 * (its `schema` names the schema file beside it), the constraints that could
 * not be broken in isolation on stderr.
 */
function sampleInvalid(request: SampleRequest, schema: unknown, resolveRef: (ref: string) => unknown): CommandResult {
  const name = path.basename(request.schemaFile);
  const result = generateNegatives(schema, { resolveRef });
  if (!result.ok) {
    return err(`Cannot generate invalid samples for ${name}:\n${result.errors.map((e) => `  ${e}`).join('\n')}\n`, EXIT.data);
  }
  const suite = negativeSuite(`./${name}`, result.cases);
  // Nothing generated is the data code in either output form.
  const code = result.cases.length ? EXIT.ok : EXIT.data;
  if (request.json) { return jsonOut({ suite, cases: result.cases, skipped: result.skipped }, code); }
  const skipped = result.skipped.length
    ? `Skipped ${result.skipped.length} constraint(s) that cannot be broken in isolation:\n${result.skipped.map((k) => `  ${k.keyword} at ${k.schemaPath}: ${k.reason}`).join('\n')}\n`
    : '';
  if (!result.cases.length) {
    return err(`No constraint of ${name} can be broken in isolation.\n${skipped}`, EXIT.data);
  }
  return out(`${JSON.stringify(suite, null, 2)}\n`, EXIT.ok, skipped);
}

// ── diff (F27-FR-06) ─────────────────────────────────────────────────────────

export interface DiffRequest extends Formatted {
  oldFile: string;
  newFile: string;
  /** Gate on backward-compatibility instead of listing the changes. */
  check?: boolean;
  /** With `check`: also block on changes that cannot be proven safe. */
  strict?: boolean;
  /** Resolve each side's external `$ref`s before comparing (F15-FR-14). */
  deep?: boolean;
}

export function diff(request: DiffRequest, io: ToolkitIO): CommandResult | Promise<CommandResult> {
  const { oldFile, newFile } = request;
  const oldLoaded = loadSchema(io, oldFile);
  if ('fail' in oldLoaded) { return oldLoaded.fail; }
  const newLoaded = loadSchema(io, newFile);
  if ('fail' in newLoaded) { return newLoaded.fail; }

  if (!request.deep) { return renderDiff(request, diffSchemas(oldLoaded.schema, newLoaded.schema)); }
  // F15-FR-14 / F26-FR-13 — each side's references resolve beside its own
  // file, through the same resolver bundling uses (F14), before the pure
  // comparison runs.
  const side = (file: string, schema: unknown) => {
    const rootId = path.resolve(io.cwd, file);
    return { schema, rootId, resolve: makeResolver(io, rootId) };
  };
  return deepDiffSchemas(side(oldFile, oldLoaded.schema), side(newFile, newLoaded.schema))
    .then((entries) => renderDiff(request, entries))
    .catch((e: unknown) => err(`Cannot resolve the schemas' references: ${(e as Error).message}\n`, EXIT.data));
}

function renderDiff(request: DiffRequest, entries: DiffEntry[]): CommandResult {
  const { oldFile, newFile } = request;
  const header = `${path.basename(newFile)} vs ${path.basename(oldFile)}`;
  const strict = request.strict === true;

  const format = formatOf(request);
  if (request.check) {
    const verdict = compatibilityVerdict(entries, { strict });
    const code = verdictExitCode(verdict);
    if (format === 'github' || format === 'sarif' || format === 'junit') {
      // F27-FR-22 — a breaking change is an error; an unclassified one blocks
      // (a warning) only in strict mode, and is a note otherwise.
      const findings: Finding[] = entries
        .filter((e) => e.kind === 'breaking' || e.kind === 'unclassified')
        .map((e) => ({
          message: `${e.path || '(root)'}: ${e.change}`,
          level: e.kind === 'breaking' ? 'error' : strict ? 'warning' : 'note',
          ruleId: e.kind,
        }));
      return ciReport(format, [{ file: newFile, findings }], 'diff --check', code);
    }
    if (format === 'json') { return jsonOut({ verdict, header }, code); }
    return out(`${renderCompatReport(entries, header, { strict })}\n`, code);
  }

  if (format === 'json') {
    return jsonOut({ header, summary: summarise(entries), entries }, EXIT.ok);
  }
  return out(`${renderReport(entries, header)}\n`);
}

// ── bundle (F27-FR-07) ───────────────────────────────────────────────────────

export interface BundleRequest extends Output {
  schemaFile: string;
  /** Inline every `$ref` target instead of collecting them into `$defs`. */
  dereference?: boolean;
}

export async function bundle(request: BundleRequest, io: ToolkitIO): Promise<CommandResult> {
  const { schemaFile } = request;
  const rootAbs = path.resolve(io.cwd, schemaFile);
  const loaded = loadSchema(io, schemaFile);
  if ('fail' in loaded) { return loaded.fail; }

  const resolver = makeResolver(io, rootAbs);
  let bundled;
  try {
    bundled = request.dereference
      ? await dereferenceSchema(loaded.schema, resolver)
      : await bundleSchema(loaded.schema, resolver, { rootId: rootAbs });
  } catch (e) {
    return err(`Cannot bundle ${schemaFile}: ${(e as Error).message}\n`, EXIT.data);
  }
  // Emit only the self-contained schema; strippedIds is internal bookkeeping.
  if (request.json) { return jsonOut({ schema: bundled.schema }, EXIT.ok); }
  return out(`${JSON.stringify(bundled.schema, null, 2)}\n`);
}

/** A filesystem/HTTP `$ref` resolver over the injected IO (the editor's
 *  resolver minus auth/cache): reads relative/absolute refs from disk and
 *  fetches remote ones, each target once per run (`createRefResolver`). */
function makeResolver(io: ToolkitIO, rootAbs: string): DocResolver {
  return createRefResolver(rootAbs, async (id: string): Promise<ResolvedDoc> => {
    const text = isRemote(id) ? await io.fetchText(id) : io.readFile(id);
    return { id, schema: parseSchemaText(text, languageForSchemaSource(id)) ?? {} };
  });
}

// ── migrate (F27-FR-08) ──────────────────────────────────────────────────────

export interface MigrateRequest extends Output {
  schemaFile: string;
  target: TargetDraft;
}

export function migrate(request: MigrateRequest, io: ToolkitIO): CommandResult {
  const { schemaFile, target } = request;
  const loaded = loadSchema(io, schemaFile);
  if ('fail' in loaded) { return loaded.fail; }

  const { schema, changes } = migrateSchema(loaded.schema, target);
  const notes = changes.filter(c => c.kind === 'note');
  const rewrites = changes.filter(c => c.kind !== 'note');
  if (request.json) { return jsonOut({ schema, changes: rewrites, notes }, EXIT.ok); }
  const changeLog = (rewrites.length
    ? `${rewrites.length} change(s):\n${rewrites.map((c) => `  ${c.path || '(root)'}: ${c.change}`).join('\n')}\n`
    : notes.length ? 'No schema changes.\n' : 'No changes — schema already conforms to the target draft.\n')
    + (notes.length ? `Manual review required:\n${notes.map(c => `  ${c.path}: ${c.change}`).join('\n')}\n` : '');
  return out(`${JSON.stringify(schema, null, 2)}\n`, EXIT.ok, changeLog);
}

// ── infer (F27-FR-11) ─────────────────────────────────────────────────────────

export interface InferRequest extends Output {
  dataFile: string;
  /** Draft whose meta-schema the result declares (default 2020-12). */
  target?: TargetDraft;
  /** Structural pass only: no `format`/`enum` inferred from the values. */
  plain?: boolean;
}

export function infer(request: InferRequest, io: ToolkitIO): CommandResult {
  const { dataFile, target = '2020-12' } = request;
  const abs = path.resolve(io.cwd, dataFile);
  let text: string;
  try {
    text = io.readFile(abs);
  } catch {
    return err(`Cannot read file: ${dataFile}\n`, EXIT.data);
  }
  const languageId = languageIdForPath(abs) ?? 'json';
  let data: unknown;
  try {
    const items = parseDataText(text, languageId);
    // A JSONL file infers over the array of its records; every other format is a
    // single document, which parseDataText wraps in a one-element array.
    data = languageId === 'jsonl' ? items : items[0];
  } catch (e) {
    return err(`Cannot parse ${dataFile}: ${(e as Error).message}\n`, EXIT.data);
  }
  const structural = createSchema(data as object) as Record<string, unknown>;
  // F06-FR-13/14 — add format/enum from the observed values unless --plain asks
  // for the structural pass alone (F06-FR-15).
  const schema = (request.plain ? structural : enrichInferredSchema(structural, data)) as Record<string, unknown>;
  // Declare the target draft's meta-schema (F06/F22), default 2020-12 (latest).
  const withDraft = { $schema: META_SCHEMA[target], ...schema };
  if (request.json) { return jsonOut({ schema: withDraft }, EXIT.ok); }
  return out(`${JSON.stringify(withDraft, null, 2)}\n`);
}

// ── sample (F27-FR-12) ────────────────────────────────────────────────────────

export interface SampleRequest extends Output {
  schemaFile: string;
  /** Emit invalid (negative) cases as an F29 suite instead of one valid sample (F16-FR-14). */
  invalid?: boolean;
}

export function sample(request: SampleRequest, io: ToolkitIO): CommandResult {
  const { schemaFile } = request;
  const loaded = loadSchema(io, schemaFile);
  if ('fail' in loaded) { return loaded.fail; }

  // Resolve same-document ($ref "#/…") pointers against the root schema (F16).
  const resolveRef = (ref: string): unknown => {
    const { uri, fragment } = parseRef(ref);
    if (uri !== '') { return undefined; } // external refs are out of scope for sample
    return resolvePointer(loaded.schema, parseJsonPointer(fragment));
  };
  if (request.invalid) { return sampleInvalid(request, loaded.schema, resolveRef); }
  const result = generateAndValidate(loaded.schema, { resolveRef });
  if (!result.ok) {
    return err(`Cannot generate a valid sample for ${path.basename(schemaFile)}:\n${result.errors.map((e) => `  ${e}`).join('\n')}\n`, EXIT.data);
  }
  if (request.json) { return jsonOut({ sample: result.value }, EXIT.ok); }
  return out(`${JSON.stringify(result.value, null, 2)}\n`);
}

// ── types (F27-FR-13) ─────────────────────────────────────────────────────────

export interface TypesRequest extends Output {
  schemaFile: string;
  /** One of `TARGET_LANGUAGES` (F18). */
  target: TargetLanguage;
}

export async function types(request: TypesRequest, io: ToolkitIO): Promise<CommandResult> {
  const { schemaFile, target } = request;
  const rootAbs = path.resolve(io.cwd, schemaFile);
  const loaded = loadSchema(io, schemaFile);
  if ('fail' in loaded) { return loaded.fail; }

  // F18 runs on a self-contained schema, so bundle external refs first (F14).
  const stem = path.basename(schemaFile).replace(/\.[^.]+$/, '');
  let code: string;
  try {
    const bundled = await bundleSchema(loaded.schema, makeResolver(io, rootAbs), { rootId: rootAbs });
    code = await generateCode(bundled.schema, stem, target);
  } catch (e) {
    return err(`Cannot generate ${target.label} types for ${schemaFile}: ${(e as Error).message}\n`, EXIT.data);
  }
  if (request.json) { return jsonOut({ lang: target.id, code }, EXIT.ok); }
  return out(code.endsWith('\n') ? code : `${code}\n`);
}

// ── coverage (F27-FR-14) ──────────────────────────────────────────────────────

export interface CoverageRequest extends Output {
  dataFiles: string[];
  schema: string;
}

export function coverage(request: CoverageRequest, io: ToolkitIO): CommandResult {
  const { dataFiles, schema: schemaFile } = request;
  const loaded = loadSchema(io, schemaFile);
  if ('fail' in loaded) { return loaded.fail; }

  const instances: unknown[] = [];
  for (const dataFile of dataFiles) {
    const dataAbs = path.resolve(io.cwd, dataFile);
    try {
      instances.push(...parseDataText(io.readFile(dataAbs), languageIdForPath(dataAbs) ?? 'json'));
    } catch (e) {
      return err(`Cannot read or parse ${dataFile}: ${(e as Error).message}\n`, EXIT.data);
    }
  }
  const result = computeCoverage(loaded.schema, instances);
  const header = `${dataFiles.map((f) => path.basename(f)).join(', ')} vs ${path.basename(schemaFile)}`;
  if (request.json) {
    return jsonOut({
      total: result.total,
      exercised: result.exercised.map((p) => p.dataPath),
      unexercised: result.unexercised.map((p) => p.dataPath),
      percent: result.percent,
    }, EXIT.ok);
  }
  return out(`${renderCoverageReport(result, header)}\n`);
}

// ── test (F27-FR-17) ─────────────────────────────────────────────────────────

/** Read + parse a suite fixture file into its single instance.
 *  F29-FR-14 — the path comes from the suite's contents, so it is confined to
 *  the directory the CLI was invoked from. */
function loadInstanceFile(io: ToolkitIO, baseDir: string, relPath: string): unknown {
  const abs = resolveWithin(io.cwd, baseDir, relPath);
  if (!abs) { throw new Error(outsideRootMessage(relPath)); }
  return parseDataText(io.readFile(abs), languageIdForPath(abs) ?? 'json')[0];
}

export interface TestRequest extends Formatted {
  suiteFiles: string[];
}

export async function test(request: TestRequest, io: ToolkitIO): Promise<CommandResult> {
  const { suiteFiles } = request;

  const reports: string[] = [];
  const payloads: Array<{ suite: string; file: string; result: SuiteResult }> = [];
  let failed = 0;

  for (const suiteFile of suiteFiles) {
    const suiteAbs = path.resolve(io.cwd, suiteFile);
    let raw: unknown;
    try {
      raw = parseDataText(io.readFile(suiteAbs), languageIdForPath(suiteAbs) ?? 'json')[0];
    } catch (e) {
      return err(`Cannot read or parse ${suiteFile}: ${(e as Error).message}\n`, EXIT.data);
    }
    const parsed = parseTestSuite(raw);
    if (!parsed.ok) {
      const problems = parsed.problems
        .map((p: SuiteProblem) => `  ${p.pointer || '(root)'}: ${p.message}`)
        .join('\n');
      return err(`Malformed suite ${suiteFile}:\n${problems}\n`, EXIT.data);
    }

    const suiteDir = path.dirname(suiteAbs);
    const ref = parsed.suite.schemaRef;
    let schema: unknown;
    let compile: CompileOptions;
    try {
      // The runner never fetches (F29-NFR-02), so the schema is resolved here.
      // F29-FR-14 — a local ref is suite content, so it is confined to the
      // directory the CLI was invoked from, like the fixtures.
      const source = isRemote(ref) ? ref : resolveWithin(io.cwd, suiteDir, ref);
      if (!source) { throw new Error(outsideRootMessage(ref)); }
      const text = isRemote(source) ? await io.fetchText(source) : io.readFile(source);
      schema = parseSchemaText(text, languageForSchemaSource(source));
      if (schema === undefined) { throw new Error('schema does not parse'); }
      compile = await compileOptions(io, schema, source);
    } catch (e) {
      return err(`Cannot load schema "${ref}" for ${suiteFile}: ${(e as Error).message}\n`, EXIT.data);
    }

    const result = runTestSuite(parsed.suite, schema, {
      compile,
      loadInstance: (relPath: string) => loadInstanceFile(io, suiteDir, relPath),
    });
    failed += result.failed;
    payloads.push({ suite: path.basename(suiteFile), file: suiteFile, result });
    reports.push(renderSuiteReport(result, path.basename(suiteFile)));
  }

  const code = failed ? EXIT.finding : EXIT.ok;
  const format = formatOf(request);
  if (format === 'github' || format === 'sarif' || format === 'junit') {
    // F27-FR-22 — one item per suite case, named for the case.
    const items: CheckedItem[] = payloads.flatMap(({ file, result }) => result.cases.map((c: CaseResult) => ({
      file,
      name: c.name,
      findings: c.passed ? [] : [{ message: c.message ?? `expected ${c.expect}`, level: 'error' as const, ruleId: 'failing-case' }],
    })));
    return ciReport(format, items, 'test', code);
  }
  if (format === 'json') {
    return jsonOut({
      suites: payloads.map(({ suite, result }) => ({
        suite,
        total: result.total,
        passed: result.passed,
        failed: result.failed,
        cases: result.cases.map((c: CaseResult) => ({
          name: c.name, expect: c.expect, passed: c.passed, message: c.message ?? null,
        })),
      })),
      failed,
    }, code);
  }
  return out(`${reports.join('\n')}\n`, code);
}

// ── graph (F27-FR-16) ─────────────────────────────────────────────────────────

export interface GraphRequest extends Output {
  schemaFile: string;
  /** Render the laid-out graph as SVG instead of the text report. */
  svg?: boolean;
}

export function graph(request: GraphRequest, io: ToolkitIO): CommandResult {
  const { schemaFile } = request;
  const loaded = loadSchema(io, schemaFile);
  if ('fail' in loaded) { return loaded.fail; }

  const graph = buildRefGraph(loaded.schema);
  if (request.svg) {
    return out(`${renderGraphSvg(layoutGraph(graph))}\n`);
  }
  if (request.json) {
    return jsonOut({ summary: summarizeGraph(graph), cycle: detectCycle(graph) ?? null, nodes: graph.nodes, edges: graph.edges }, EXIT.ok);
  }
  const cycle = detectCycle(graph);
  const cycleLine = cycle ? `\ncycle: ${cycle.join(' → ')}` : '';
  return out(`${summarizeGraph(graph)}${cycleLine}\n\n${renderAdjacencyList(graph)}\n`);
}

// ── validate --workspace (F27-FR-15) ──────────────────────────────────────────

/** The inline `$schema` binding of a parsed data document, or undefined — a
 *  non-meta-schema `$schema` string is a data-file binding (F10/F20-FR-02); a
 *  meta-schema value means the file is itself a schema, not a bound data file. */
function inlineSchemaRef(parsed: unknown, text: string, languageId: string): string | undefined {
  // Every F10 form counts, as in the editor: a YAML file bound by the
  // `# yaml-language-server: $schema=` comment has no `$schema` key to parse.
  const written = inlineSchemaReference(text, languageId)?.url;
  const ref = written || (parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>).$schema
    : undefined);
  if (typeof ref !== 'string' || isMetaSchemaRef(ref)) { return undefined; }
  return ref;
}

export interface ValidateWorkspaceRequest extends Formatted {
  /** Directory to scan (default: the invocation directory). */
  dir?: string;
}

export async function validateWorkspace(request: ValidateWorkspaceRequest, io: ToolkitIO): Promise<CommandResult> {
  const dirArg = request.dir;
  const dir = path.resolve(io.cwd, dirArg ?? '.');
  const files = io.walk(dir)
    .filter((f) => languageIdForPath(f) !== undefined)
    .sort(byCodeUnit);

  const results: FileResult[] = [];
  for (const abs of files) {
    const relPath = path.relative(dir, abs) || path.basename(abs);
    const languageId = languageIdForPath(abs) ?? 'json';
    let items: unknown[];
    let dataText: string;
    try {
      dataText = io.readFile(abs);
      items = parseDataText(dataText, languageId);
    } catch {
      continue; // unparseable / unreadable file — not a schema-bound data file
    }
    const ref = inlineSchemaRef(items[0], dataText, languageId);
    if (!ref) { continue; } // only inline-$schema-bound data files are in scope

    const schemaAbs = isRemote(ref) ? ref : path.resolve(path.dirname(abs), ref);
    let schema: unknown;
    let compile: CompileOptions;
    try {
      const text = isRemote(schemaAbs) ? await io.fetchText(schemaAbs) : io.readFile(schemaAbs);
      schema = parseSchemaText(text, languageForSchemaSource(schemaAbs));
      if (schema === undefined) { throw new Error('schema does not parse'); }
      compile = await compileOptions(io, schema, schemaAbs);
    } catch (e) {
      results.push({ relPath, folder: '', kind: 'data', status: 'binding-failed', schemaRef: ref, issues: [{ message: `Cannot load schema "${ref}": ${(e as Error).message}` }] });
      continue;
    }
    let issues;
    try {
      issues = validateInstances(items, schema, dataText, languageId, compile);
    } catch (e) {
      issues = [{ message: `Cannot validate: ${(e as Error).message}` }];
    }
    results.push({ relPath, folder: '', kind: 'data', status: issues.length ? 'errors' : 'valid', schemaRef: ref, issues });
  }

  const meta: RunMeta = { truncated: false, maxFiles: files.length, untrusted: false, skippedLarge: 0 };
  const hasErrors = results.some((r) => r.status === 'errors' || r.status === 'binding-failed');
  const code = hasErrors ? EXIT.finding : EXIT.ok;
  const format = formatOf(request);
  if (format === 'github' || format === 'sarif' || format === 'junit') {
    const items: CheckedItem[] = results.map((r) => ({
      file: path.join(dirArg ?? '.', r.relPath).split(path.sep).join('/'),
      findings: r.issues.map((i) => ({
        message: i.message, level: 'error' as const, ruleId: r.status === 'binding-failed' ? 'binding-failed' : 'validation-error',
        ...(i.line === undefined ? {} : { line: i.line + 1 }),
      })),
    }));
    return ciReport(format, items, 'validate --workspace', code);
  }
  if (format === 'json') {
    return jsonOut({ results, checked: results.length }, code);
  }
  if (!results.length) {
    return out(`No inline-$schema-bound data files found under ${dirArg ?? '.'}.\n`);
  }
  return out(`${renderMarkdownReport(results, meta)}\n`, code);
}
