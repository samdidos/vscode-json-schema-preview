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
 * Classify a schema by its declared `$schema` URI (F03-FR-15). Without one, the
 * draft is inferred from the keywords the schema uses: a 2020-12-only or
 * 2019-09-only keyword selects that draft, a keyword both share selects
 * 2020-12 (2019-09 when some `items` is an array, its tuple form), and anything
 * else is draft-07.
 */
export function draftOf(schema: unknown): SchemaDraft {
  const dollar =
    schema && typeof schema === 'object'
      ? (schema as Record<string, unknown>).$schema
      : undefined;
  if (typeof dollar === 'string') {
    if (dollar.includes('2020-12')) { return '2020-12'; }
    if (dollar.includes('2019-09')) { return '2019-09'; }
    if (/draft-04/.test(dollar)) { return 'draft-04'; }
    if (/draft-06/.test(dollar)) { return 'draft-06'; }
    return 'draft-07';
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
 * (password rules). The fallback runs only for a pattern without nested
 * quantifiers (safe-regex2's star-height check), the shape behind exponential
 * backtracking; any other is refused, which fails the schema's compilation
 * with a message naming the pattern.
 */
export const linearRegExp: RegExpEngine = Object.assign(
  (pattern: string, u: string): { test: (s: string) => boolean } => {
    let compiled: { matcher: (s: string) => { find: () => boolean } } | undefined;
    try {
      const { RE2JS } = require('re2js') as typeof import('re2js');
      compiled = RE2JS.compile(pattern);
    } catch {
      compiled = undefined;
    }
    if (compiled) {
      const re2 = compiled;
      return { test: (s: string) => re2.matcher(s).find() };
    }
    const isSafe = require('safe-regex2') as (re: string) => boolean;
    if (!isSafe(pattern)) {
      throw new Error(`pattern "${pattern}" needs lookaround or backreferences, which only the backtracking engine supports, and its nested quantifiers could make validation hang — rewrite it without nesting a repeated group`);
    }
    const native = new RegExp(pattern, u);
    return { test: (s: string) => native.test(s) };
  },
  // Only read by Ajv's standalone code generation, which this project does not use.
  { code: 'require("re2js").RE2JS' },
);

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
export function createAjv(schema: unknown, opts: object): AjvInstance {
  const draft = draftOf(schema);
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
export function normaliseDraft(schema: unknown): unknown {
  if (draftOf(schema) !== 'draft-04') { return schema; }
  return migrateSchema(schema, 'draft-07').schema;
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
  const root = normaliseDraft(schema);
  const ajv = createAjv(root, ajvOpts);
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
