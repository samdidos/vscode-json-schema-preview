// F03-FR-15/19/20/22 — the shared Ajv pipeline. Selects the dialect that matches a
// schema's draft, registers format assertions and the older meta-schemas, and
// compiles a schema together with the external documents its `$ref`s name.
//
// Under a single draft-07 Ajv with `strict: false`, keywords a newer draft
// introduced (2020-12's `prefixItems`, `$dynamicRef`; 2019-09's
// `unevaluatedProperties`, …) are silently ignored rather than enforced, so a
// schema authored against a newer draft can validate incorrectly with no
// warning. `draftOf` is a pure function of the schema; `createAjv` instantiates
// the matching dialect.

import { migrateSchema } from './draftMigration';
import { createHash } from 'crypto';
import { standardDraftOf, knownDialect, metaSchemaDraft } from './dialects';

export type SchemaDraft = '2020-12' | '2019-09' | 'draft-07' | 'draft-06' | 'draft-04';

/** Keywords only 2020-12 defines (F03-FR-15, absent `$schema`). */
const KEYWORDS_2020 = ['prefixItems', '$dynamicRef', '$dynamicAnchor'];
/** Keywords only 2019-09 defines. */
const KEYWORDS_2019 = ['$recursiveRef', '$recursiveAnchor'];
/** Keywords 2019-09 and 2020-12 share, absent from draft-07. */
const KEYWORDS_MODERN = [
  'unevaluatedProperties', 'unevaluatedItems', 'dependentRequired', 'dependentSchemas',
  'minContains', 'maxContains',
];
/** Keywords whose values are instance data, never subschemas. */
const DATA_KEYWORDS = new Set(['enum', 'const', 'default', 'examples']);
/** Keywords whose value maps user-chosen names to subschemas. */
const NAME_MAPS = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas', 'dependencies']);

/** Every keyword used anywhere in `schema`, skipping instance data and names. */
function keywordsUsed(schema: unknown): Set<string> {
  const used = new Set<string>();
  // The tuple form of `items` (an array) is 2019-09's, not 2020-12's; recorded
  // under a name no real keyword can have.
  const walk = (node: unknown, names: boolean, depth: number): void => {
    if (depth > 64 || node === null || typeof node !== 'object') { return; }
    if (Array.isArray(node)) { node.forEach(n => walk(n, false, depth + 1)); return; }
    for (const [key, value] of Object.entries(node)) {
      if (names) { walk(value, false, depth + 1); continue; }
      used.add(key);
      if (key === 'items' && Array.isArray(value)) { used.add(' tuple-items'); }
      if (!DATA_KEYWORDS.has(key)) { walk(value, NAME_MAPS.has(key), depth + 1); }
    }
  };
  walk(schema, false, 0);
  return used;
}

/**
 * Classify a schema by its declared `$schema` URI (F03-FR-15). A custom
 * dialect (F03-FR-24) takes the draft its meta-schema — `meta`, when the
 * caller loaded it — is itself written in. Without either, the draft is
 * inferred from the keywords the schema uses: a 2020-12-only or 2019-09-only
 * keyword selects that draft, a keyword both share selects 2020-12 (2019-09
 * when some `items` is an array, its tuple form), and anything else is
 * draft-07.
 */
export function draftOf(schema: unknown, meta?: unknown): SchemaDraft {
  const dollar =
    schema && typeof schema === 'object'
      ? (schema as Record<string, unknown>).$schema
      : undefined;
  if (typeof dollar === 'string') {
    const declared = standardDraftOf(dollar) ?? knownDialect(dollar)?.draft ?? metaSchemaDraft(meta);
    if (declared) { return declared; }
  }
  if (!schema || typeof schema !== 'object') { return 'draft-07'; }
  const used = keywordsUsed(schema);
  if (KEYWORDS_2020.some(k => used.has(k))) { return '2020-12'; }
  if (KEYWORDS_2019.some(k => used.has(k))) { return '2019-09'; }
  if (KEYWORDS_MODERN.some(k => used.has(k))) {
    return used.has(' tuple-items') ? '2019-09' : '2020-12';
  }
  return 'draft-07';
}

type AjvInstance = import('ajv').default;
type AjvCtor = new (o: object) => AjvInstance;
type RegExpEngine = NonNullable<NonNullable<import('ajv').Options['code']>['regExp']>;

/**
 * The regular-expression engine Ajv compiles a schema's `pattern`,
 * `patternProperties` and `propertyNames` patterns with (F03-FR-22). A schema
 * can come from a remote URL, so its patterns are untrusted: a backtracking
 * engine lets a crafted pattern hang validation (ReDoS). RE2 (re2js, pure JS)
 * matches in linear time. RE2 has no lookaround or backreferences, so a
 * pattern using them falls back to the native engine rather than failing to
 * compile — JSON Schema patterns are ECMA-262, and such patterns are common
 * (password rules). ECMA-262's `\uXXXX` escapes are first respelled for RE2
 * ({@link toRe2Syntax}), so they alone never force the fallback.
 *
 * A fallback pattern without nested quantifiers (safe-regex2's star-height
 * check) cannot backtrack exponentially and runs directly. One that nests
 * them is not refused — the check is a heuristic, and it flags patterns real
 * schemas rely on (SchemaStore's `pyproject` and Expo schemas among them) —
 * but runs under {@link budgeted}, which stops a match that takes too long.
 */
export const linearRegExp: RegExpEngine = Object.assign(
  (pattern: string, u: string): { test: (s: string) => boolean; toString: () => string } => {
    // Ajv keeps one compiled pattern per distinct `toString()` and hands that
    // one to every keyword whose pattern stringifies the same, so each tester
    // must stringify to its own pattern, as a native RegExp does. Without it
    // every pattern in a schema shares "[object Object]" and is tested with
    // whichever was compiled first.
    const toString = (): string => `/${pattern}/${u}`;
    let compiled: { matcher: (s: string) => { find: () => boolean } } | undefined;
    try {
      const { RE2JS } = require('re2js') as typeof import('re2js');
      compiled = RE2JS.compile(toRe2Syntax(pattern));
    } catch {
      compiled = undefined;
    }
    if (compiled) {
      const re2 = compiled;
      return { test: (s: string) => re2.matcher(s).find(), toString };
    }
    const native = new RegExp(pattern, u);
    const isSafe = require('safe-regex2') as (re: string) => boolean;
    return { test: isSafe(pattern) ? (s: string) => native.test(s) : budgeted(native), toString };
  },
  // Only read by Ajv's standalone code generation, which this project does not use.
  { code: 'require("re2js").RE2JS' },
);

/** How long one match on the backtracking engine may run (F03-FR-22). */
export const PATTERN_BUDGET_MS = 100;
/** After a match is stopped, how long budgeted patterns answer without running. */
const PATTERN_COOLDOWN_MS = 2000;

let budgetExhaustedAt = -Infinity;
let budgetContext: { script: import('vm').Script; sandbox: { re?: RegExp; s?: string } } | undefined;

/**
 * A tester that runs `native` for at most {@link PATTERN_BUDGET_MS} per value
 * (F03-FR-22). The match runs inside a `vm` context because that is the one
 * way Node can interrupt a regular expression in mid-backtrack. A match that
 * is stopped counts as no match — catastrophic backtracking is what a
 * non-matching value triggers — and for {@link PATTERN_COOLDOWN_MS} afterwards
 * every budgeted pattern answers "no match" without running, so a schema full
 * of such patterns, or a document full of such values, costs one budget per
 * cooldown rather than one per value.
 */
function budgeted(native: RegExp): (s: string) => boolean {
  return (s: string): boolean => {
    if (Date.now() - budgetExhaustedAt < PATTERN_COOLDOWN_MS) { return false; }
    const vm = require('vm') as typeof import('vm');
    if (!budgetContext) {
      const sandbox: { re?: RegExp; s?: string } = Object.create(null);
      vm.createContext(sandbox);
      budgetContext = { script: new vm.Script('re.test(s)'), sandbox };
    }
    const { script, sandbox } = budgetContext;
    sandbox.re = native;
    sandbox.s = s;
    try {
      return script.runInContext(sandbox, { timeout: PATTERN_BUDGET_MS }) === true;
    } catch {
      budgetExhaustedAt = Date.now();
      return false;
    } finally {
      sandbox.re = undefined;
      sandbox.s = undefined;
    }
  };
}

/** Forget an exhausted budget — for tests, which would otherwise wait it out. */
export function resetPatternBudget(): void {
  budgetExhaustedAt = -Infinity;
}

/** ECMA-262's white space and line terminators (`\s`), written for RE2. */
const ECMA_SPACE = '\\t\\n\\x{0B}\\f\\r \\x{A0}\\x{1680}\\x{2000}-\\x{200A}\\x{2028}\\x{2029}\\x{202F}\\x{205F}\\x{3000}\\x{FEFF}';
/** ECMA-262's line terminators, which `.` does not match. */
const ECMA_LINE_TERMINATORS = '\\n\\r\\x{2028}\\x{2029}';
/** A `\uXXXX` or `\u{X…}` escape body, matched where it starts (sticky). */
const UNICODE_ESCAPE = /u\{([0-9a-fA-F]{1,6})\}|u([0-9a-fA-F]{4})/y;

/**
 * `pattern` rewritten for RE2 so it means what ECMA-262 says (F03-FR-22,
 * F03-FR-25). `\uXXXX` and `\u{X…}` escapes are written the way RE2 spells
 * a code point, `\x{X…}`: they mean the same thing, and without the rewrite
 * such a pattern would leave the linear engine for no reason (a surrogate half
 * is left as written, so RE2 rejects it and the pattern runs natively, where
 * the pair is one code point). `\s`, `\S` and `.` are given their ECMA-262
 * sets: RE2's `\s` is ASCII white space only, and its `.` matches `\r`, so
 * left alone a value would match differently on the two engines. Inside a
 * character class `.` and `[` are literals (the `[` escaped, or RE2 would read
 * `[:alpha:]` as a POSIX class); a `\S` there cannot be spelled as a set
 * RE2 accepts, so the pattern is left unrewritable and runs natively. An
 * escaped backslash (`\\u0041`) is one escape, never the start of another.
 */
function toRe2Syntax(pattern: string): string {
  let out = '';
  let inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '\\') {
      UNICODE_ESCAPE.lastIndex = i + 1;
      const unicode = UNICODE_ESCAPE.exec(pattern);
      if (unicode) {
        const hex = unicode[1] ?? unicode[2];
        const code = parseInt(hex, 16);
        out += code >= 0xd800 && code <= 0xdfff ? `\\${unicode[0]}` : `\\x{${hex}}`;
        i += unicode[0].length;
        continue;
      }
      const next = pattern[i + 1] ?? '';
      if (next === 's') {
        out += inClass ? ECMA_SPACE : `[${ECMA_SPACE}]`;
      } else if (next === 'S') {
        if (inClass) { throw new Error('\\S inside a character class has no RE2 spelling'); }
        out += `[^${ECMA_SPACE}]`;
      } else {
        out += c + next;
      }
      i++;
      continue;
    }
    if (inClass) {
      if (c === ']') { inClass = false; }
      // A `[` in a class is a literal in ECMA-262, but RE2 reads `[:alpha:]`
      // there as a POSIX class: escaped, it is a literal in both.
      out += c === '[' ? '\\[' : c;
      continue;
    }
    if (c === '[') {
      // ECMA-262's `[]` matches nothing and `[^]` anything, while RE2 reads
      // a `]` right after the bracket as a literal: no shared spelling, so
      // such a pattern runs natively.
      if (/^\^?\]/.test(pattern.slice(i + 1))) { throw new Error('an empty class has no RE2 spelling'); }
      inClass = true;
      out += c;
      continue;
    }
    out += c === '.' ? `[^${ECMA_LINE_TERMINATORS}]` : c;
  }
  return out;
}

const DRAFT_06_META = 'http://json-schema.org/draft-06/schema';
const DRAFT_07_META = 'http://json-schema.org/draft-07/schema';

/**
 * Instantiate the AJV dialect matching `schema`'s draft (F03-FR-15):
 * `Ajv2020` for 2020-12, `Ajv2019` for 2019-09, else the draft-07 `Ajv`
 * (draft-04 and draft-06 run on it — see {@link compileSchema}). Every
 * instance knows the draft-06 and draft-07 meta-schemas, so a document that
 * declares one compiles under any dialect, and asserts `format`s unless
 * `validateFormats: false` is passed (F03-FR-20). Ajv's console logging is
 * off unless `opts.logger` says otherwise: an unknown format is not an error.
 */
export function createAjv(schema: unknown, opts: object, meta?: unknown): AjvInstance {
  const draft = draftOf(schema, meta);
  const Ctor: AjvCtor = draft === '2020-12'
    ? require('ajv/dist/2020').default
    : draft === '2019-09'
      ? require('ajv/dist/2019').default
      : require('ajv').default;
  const ajv = new Ctor({ logger: false, ...opts, code: { regExp: linearRegExp, ...(opts as { code?: object }).code } });
  if (!ajv.getSchema(DRAFT_06_META)) {
    ajv.addMetaSchema(require('ajv/dist/refs/json-schema-draft-06.json'));
  }
  if (!ajv.getSchema(DRAFT_07_META)) {
    ajv.addMetaSchema(require('ajv/dist/refs/json-schema-draft-07.json'));
  }
  if ((opts as { validateFormats?: boolean }).validateFormats !== false) {
    const addFormats = require('ajv-formats').default as (a: AjvInstance) => AjvInstance;
    addFormats(ajv);
  }
  return ajv;
}

/**
 * The form of `schema` the draft-07 dialect validates identically: a draft-04
 * document has `id` renamed to `$id` and boolean `exclusiveMinimum`/`Maximum`
 * converted to the numeric form (the F22 rewrites); any other document is
 * returned as is.
 */
export function normaliseDraft(schema: unknown, meta?: unknown): unknown {
  if (draftOf(schema, meta) !== 'draft-04') { return schema; }
  return migrateSchema(schema, 'draft-07').schema;
}

/**
 * F03-FR-24 — the URI of `schema`'s custom meta-schema (resolved against its
 * `$id`, else `baseUri`), when its `$schema` names neither a standard draft
 * nor a dialect known offline. Undefined otherwise.
 */
export function customMetaSchemaUri(schema: unknown, baseUri?: string): string | undefined {
  if (!isObjectSchema(schema) || typeof schema.$schema !== 'string') { return undefined; }
  const dollar = schema.$schema;
  if (standardDraftOf(dollar) || knownDialect(dollar)) { return undefined; }
  const id = typeof schema.$id === 'string' ? schema.$id : undefined;
  for (const base of [id && baseUri ? safeUrl(id, baseUri) : id, baseUri, undefined]) {
    const resolved = safeUrl(dollar, base);
    if (resolved) { return resolved; }
  }
  return dollar;
}

function safeUrl(ref: string, base?: string): string | undefined {
  try {
    const url = new URL(ref, base);
    url.hash = '';
    return url.href;
  } catch {
    return undefined;
  }
}

export interface CompileOptions {
  /** Absolute URI of the root document, used as its base when it has no `$id`. */
  baseUri?: string;
  /** External documents by absolute URI (no fragment), see externalRefs.ts. */
  externals?: ReadonlyMap<string, unknown>;
}

/**
 * Compile `schema` with the F03 pipeline (F03-FR-15/19): the matching dialect,
 * draft-04 normalised, and every document in `externals` registered under its
 * URI so external `$ref`s resolve. A root without an `$id` is compiled under
 * `baseUri`, which is what makes its relative references resolvable.
 * Throws when the schema does not compile.
 */
export function compileSchema(schema: unknown, ajvOpts: object, opts: CompileOptions = {}): ReturnType<AjvInstance['compile']> {
  // F03-FR-24 — a custom dialect compiles under the draft its meta-schema is
  // written in (or the inferred one when it was not loaded). Its `$schema` is
  // dropped before compiling: Ajv would otherwise refuse a meta-schema it
  // cannot validate against, and keywords of vocabularies Ajv does not
  // implement are annotations under `strict: false` either way.
  const metaUri = customMetaSchemaUri(schema, opts.baseUri);
  const meta = metaUri ? opts.externals?.get(metaUri) : undefined;
  const normalised = normaliseDraft(schema, meta);
  const ajv = createAjv(normalised, ajvOpts, meta);
  let root = normalised;
  if (metaUri && isObjectSchema(normalised)) {
    const { $schema: _dialect, ...rest } = normalised;
    root = rest;
  }
  for (const [uri, doc] of opts.externals ?? []) {
    if (uri === opts.baseUri) { continue; }
    try {
      ajv.addSchema(normaliseDraft(doc) as object, uri);
    } catch {
      // A document that does not compile on its own, or whose `$id` clashes
      // with one already added, is left out: a reference to it then fails with
      // Ajv's own "can't resolve reference" message.
    }
  }
  const withBase = opts.baseUri && isObjectSchema(root) && typeof root.$id !== 'string' && typeof root.id !== 'string'
    ? { ...root, $id: opts.baseUri }
    : root;
  return ajv.compile(withBase as object);
}

function isObjectSchema(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// ── Compiled-validator reuse (S03-SR-20) ─────────────────────────────────────

/** How many compiled validators are kept; the least recently used goes first. */
export const VALIDATOR_CACHE_SIZE = 32;

const validators = new Map<string, ReturnType<AjvInstance['compile']>>();

/**
 * A key that differs whenever compilation could differ. Values JSON cannot
 * represent faithfully — non-finite numbers, bigints, dates, `undefined` —
 * are tagged (and an object that merely looks like a tag is wrapped) so
 * that, say, a YAML `.inf` and a `null` never share a key;
 * anything else unserialisable (a cycle) yields no key, and is not cached.
 * The key kept is a SHA-256 digest of that serialisation, so a cache of large
 * schemas holds 64-character keys rather than a copy of each schema.
 */
function validatorKey(schema: unknown, ajvOpts: object, opts: CompileOptions): string | undefined {
  const externals = [...(opts.externals ?? [])].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  let serialised: string;
  try {
    serialised = JSON.stringify([ajvOpts, opts.baseUri ?? null, schema, externals], function (this: unknown, key: string, value: unknown) {
      const raw: unknown = (this as Record<string, unknown>)[key];
      if (raw instanceof Date) { return { '\u0000date': value }; }
      if (typeof raw === 'bigint') { return { '\u0000bigint': raw.toString() }; }
      if (typeof raw === 'number' && !Number.isFinite(raw)) { return { '\u0000number': String(raw) }; }
      if (raw === undefined && key !== '') { return { '\u0000undefined': true }; }
      if (typeof raw === 'function') { throw new Error('unkeyable'); }
      // A real object whose keys could read as a tag is itself wrapped, so a
      // tag and a look-alike object never produce the same key.
      if (value && typeof value === 'object' && !Array.isArray(value)
        && Object.keys(value).some(k => k.startsWith('\u0000'))) {
        return { '\u0000object': Object.entries(value) };
      }
      return value;
    });
  } catch {
    return undefined;
  }
  return createHash('sha256').update(serialised).digest('hex');
}

/**
 * {@link compileSchema}, reusing the validator compiled for identical input
 * (S03-SR-20). A schema that does not compile throws every time; only
 * successful compilations are kept, at most {@link VALIDATOR_CACHE_SIZE}.
 */
export function compileSchemaCached(schema: unknown, ajvOpts: object, opts: CompileOptions = {}): ReturnType<AjvInstance['compile']> {
  const key = validatorKey(schema, ajvOpts, opts);
  if (key === undefined) { return compileSchema(schema, ajvOpts, opts); }
  const hit = validators.get(key);
  if (hit) {
    validators.delete(key);
    validators.set(key, hit);
    return hit;
  }
  const compiled = compileSchema(schema, ajvOpts, opts);
  validators.set(key, compiled);
  if (validators.size > VALIDATOR_CACHE_SIZE) {
    validators.delete(validators.keys().next().value as string);
  }
  return compiled;
}
