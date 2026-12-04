// F27-NFR-04 — the headless toolkit: every operation the project offers outside
// the editor's own UI, as a typed request plus injected I/O (`ToolkitIO`) in, a
// report and an outcome code out. This is the layer the front ends share — the
// `jstk` argv parser (`src/cli/cli.ts`), the MCP server and the editor's
// language-model tools (through `src/agentTools.ts`) — so each of them maps its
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
} from '../workspaceValidation';
import { parseSchemaText, parseRef, parseJsonPointer, resolvePointer } from '../schemaPointer';
import { languageForSchemaSource } from '../languages';
import { lintSchema } from '../schemaLinter';
import { diffSchemas, summarise, renderReport } from '../schemaDiff';
import { compatibilityVerdict, verdictExitCode, renderCompatReport } from '../schemaCompat';
import { bundleSchema, dereferenceSchema, type ResolvedDoc } from '../schemaBundler';
import { migrateSchema, META_SCHEMA, type TargetDraft } from '../draftMigration';
import { generateAndValidate } from '../sampleDataGenerator';
import { computeCoverage, renderCoverageReport } from '../schemaCoverage';
import { generateCode, type TargetLanguage } from '../typeGenerator';
import { buildRefGraph, detectCycle, summarizeGraph, renderAdjacencyList, layoutGraph, renderGraphSvg } from '../refGraph';
import {
  parseTestSuite, runTestSuite, renderSuiteReport,
  type SuiteResult, type SuiteProblem, type CaseResult,
} from '../schemaTests';
import { enrichInferredSchema } from '../inferenceEnrich';
import { resolveWithin, outsideRootMessage } from '../pathSafety';
import { byCodeUnit } from '../compare';
import { loadExternalRefs, fileUri, type DocumentLoader } from '../externalRefs';
import type { CompileOptions } from '../ajvFactory';
import { fileURLToPath } from 'url';
import { EXIT, out, err, jsonOut, type ToolkitIO, type CommandResult } from './io';

/** The drafts `migrate` and `infer` can target. */
export const TARGET_DRAFTS: readonly TargetDraft[] = ['2020-12', '2019-09', 'draft-07'];

/** Present on every request: emit the machine-readable payload instead of the report. */
interface Output {
  json?: boolean;
}

// ── Shared file loading ──────────────────────────────────────────────────────

const isRemote = (s: string): boolean => /^https?:\/\//.test(s);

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

/** The base URI and external documents `schema` (read from `source`) needs (F03-FR-19). */
async function compileOptions(io: ToolkitIO, schema: unknown, source: string): Promise<CompileOptions> {
  const baseUri = isRemote(source) ? source : fileUri(source);
  const { documents } = await loadExternalRefs(schema, baseUri, refLoader(io));
  return { baseUri, externals: documents };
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

export interface ValidateRequest extends Output {
  dataFile: string;
  /** The schema to validate against: a path, or an `http(s)` URL. */
  schema: string;
}

export async function validate(request: ValidateRequest, io: ToolkitIO): Promise<CommandResult> {
  const { dataFile, schema: schemaFile } = request;
  const loaded = await loadSchemaSource(io, schemaFile);
  if ('fail' in loaded) { return loaded.fail; }
  const compile = await compileOptions(io, loaded.schema, loaded.source);

  const dataAbs = path.resolve(io.cwd, dataFile);
  let dataText: string;
  try {
    dataText = io.readFile(dataAbs);
  } catch {
    return err(`Cannot read file: ${dataFile}\n`, EXIT.data);
  }
  const languageId = languageIdForPath(dataAbs) ?? 'json';
  let issues;
  try {
    const items = parseDataText(dataText, languageId);
    issues = validateInstances(items, loaded.schema, dataText, languageId, compile);
  } catch (e) {
    return err(`Cannot validate ${dataFile}: ${(e as Error).message}\n`, EXIT.data);
  }

  const code = issues.length ? EXIT.finding : EXIT.ok;
  if (request.json) {
    return jsonOut({
      valid: issues.length === 0,
      issues: issues.map((i) => ({ message: i.message, line: i.line === undefined ? null : i.line + 1 })),
    }, code);
  }
  if (!issues.length) {
    return out(`✓ ${path.basename(dataFile)} is valid against ${path.basename(schemaFile)}.\n`);
  }
  const lines = issues.map((i) => {
    const at = i.line === undefined ? '' : `line ${i.line + 1}: `;
    return `  ${at}${i.message}`;
  });
  return out(
    `✗ ${issues.length} validation error${issues.length === 1 ? '' : 's'} in ${path.basename(dataFile)}:\n${lines.join('\n')}\n`,
    EXIT.finding,
  );
}

// ── lint (F27-FR-05) ─────────────────────────────────────────────────────────

export interface LintRequest extends Output {
  schemaFile: string;
}

export function lint(request: LintRequest, io: ToolkitIO): CommandResult {
  const { schemaFile } = request;
  const abs = path.resolve(io.cwd, schemaFile);
  let text: string;
  try {
    text = io.readFile(abs);
  } catch {
    return err(`Cannot read file: ${schemaFile}\n`, EXIT.data);
  }
  const languageId = languageForSchemaSource(abs);
  const findings = lintSchema(text, languageId)
    .map((f) => ({ ...f, line: lineAt(text, f.offset) + 1 }))
    .sort((a, b) => a.offset - b.offset);

  const hasWarning = findings.some((f) => f.defaultSeverity === 'warning');
  const code = hasWarning ? EXIT.finding : EXIT.ok;

  if (request.json) {
    return jsonOut({
      findings: findings.map((f) => ({ ruleId: f.ruleId, message: f.message, line: f.line, severity: f.defaultSeverity })),
    }, code);
  }
  if (!findings.length) {
    return out(`✓ ${path.basename(schemaFile)}: no schema-quality findings.\n`);
  }
  const lines = findings.map((f) => `  line ${f.line} [${f.ruleId}] ${f.message}`);
  return out(`${path.basename(schemaFile)}: ${findings.length} finding(s)\n${lines.join('\n')}\n`, code);
}

// ── diff (F27-FR-06) ─────────────────────────────────────────────────────────

export interface DiffRequest extends Output {
  oldFile: string;
  newFile: string;
  /** Gate on backward-compatibility instead of listing the changes. */
  check?: boolean;
  /** With `check`: also block on changes that cannot be proven safe. */
  strict?: boolean;
}

export function diff(request: DiffRequest, io: ToolkitIO): CommandResult {
  const { oldFile, newFile } = request;
  const oldLoaded = loadSchema(io, oldFile);
  if ('fail' in oldLoaded) { return oldLoaded.fail; }
  const newLoaded = loadSchema(io, newFile);
  if ('fail' in newLoaded) { return newLoaded.fail; }

  const entries = diffSchemas(oldLoaded.schema, newLoaded.schema);
  const header = `${path.basename(newFile)} vs ${path.basename(oldFile)}`;
  const strict = request.strict === true;

  if (request.check) {
    const verdict = compatibilityVerdict(entries, { strict });
    const code = verdictExitCode(verdict);
    if (request.json) { return jsonOut({ verdict, header }, code); }
    return out(`${renderCompatReport(entries, header, { strict })}\n`, code);
  }

  if (request.json) {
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
      : await bundleSchema(loaded.schema, resolver);
  } catch (e) {
    return err(`Cannot bundle ${schemaFile}: ${(e as Error).message}\n`, EXIT.data);
  }
  // Emit only the self-contained schema; strippedIds is internal bookkeeping.
  if (request.json) { return jsonOut({ schema: bundled.schema }, EXIT.ok); }
  return out(`${JSON.stringify(bundled.schema, null, 2)}\n`);
}

/** A filesystem/HTTP `$ref` resolver over the injected IO (mirrors the
 *  extension's resolver, minus auth/cache). Reads relative/absolute refs from
 *  disk and fetches remote ones; caches each resolved document by its id. The
 *  root document's own relative refs resolve against `rootAbs` (the bundler
 *  seeds the root walk with an empty baseId). */
function makeResolver(io: ToolkitIO, rootAbs: string) {
  const cache = new Map<string, Promise<ResolvedDoc>>();
  const load = async (id: string): Promise<ResolvedDoc> => {
    const text = isRemote(id) ? await io.fetchText(id) : io.readFile(id);
    return { id, schema: parseSchemaText(text, languageForSchemaSource(id)) ?? {} };
  };
  return (uri: string, baseId: string): Promise<ResolvedDoc> => {
    const base = baseId || rootAbs;
    let id: string;
    if (isRemote(uri)) { id = uri; }
    else if (isRemote(base)) { id = new URL(uri, base).toString(); }
    else { id = path.resolve(path.dirname(base), uri); }
    let pending = cache.get(id);
    if (!pending) {
      pending = load(id);
      cache.set(id, pending);
      pending.catch(() => cache.delete(id));
    }
    return pending;
  };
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
    const bundled = await bundleSchema(loaded.schema, makeResolver(io, rootAbs));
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

export interface TestRequest extends Output {
  suiteFiles: string[];
}

export async function test(request: TestRequest, io: ToolkitIO): Promise<CommandResult> {
  const { suiteFiles } = request;

  const reports: string[] = [];
  const payloads: Array<{ suite: string; result: SuiteResult }> = [];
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
    payloads.push({ suite: path.basename(suiteFile), result });
    reports.push(renderSuiteReport(result, path.basename(suiteFile)));
  }

  const code = failed ? EXIT.finding : EXIT.ok;
  if (request.json) {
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
function inlineSchemaRef(parsed: unknown): string | undefined {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { return undefined; }
  const ref = (parsed as Record<string, unknown>).$schema;
  if (typeof ref !== 'string' || isMetaSchemaRef(ref)) { return undefined; }
  return ref;
}

export interface ValidateWorkspaceRequest extends Output {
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
    try {
      items = parseDataText(io.readFile(abs), languageId);
    } catch {
      continue; // unparseable / unreadable file — not a schema-bound data file
    }
    const ref = inlineSchemaRef(items[0]);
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
      issues = validateInstances(items, schema, io.readFile(abs), languageId, compile);
    } catch (e) {
      issues = [{ message: `Cannot validate: ${(e as Error).message}` }];
    }
    results.push({ relPath, folder: '', kind: 'data', status: issues.length ? 'errors' : 'valid', schemaRef: ref, issues });
  }

  const meta: RunMeta = { truncated: false, maxFiles: files.length, untrusted: false, skippedLarge: 0 };
  const hasErrors = results.some((r) => r.status === 'errors' || r.status === 'binding-failed');
  const code = hasErrors ? EXIT.finding : EXIT.ok;
  if (request.json) {
    return jsonOut({ results, checked: results.length }, code);
  }
  if (!results.length) {
    return out(`No inline-$schema-bound data files found under ${dirArg ?? '.'}.\n`);
  }
  return out(`${renderMarkdownReport(results, meta)}\n`, code);
}
