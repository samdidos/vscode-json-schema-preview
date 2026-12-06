// F16 — deterministic sample-data generation from a JSON Schema. Pure and
// VS Code-free: given a parsed schema it returns a valid instance (or reports
// why one cannot be produced), so it is exhaustively unit-testable. The command
// layer supplies ref resolution and does the editor I/O.

 
import { compileSchema } from './ajvFactory';

type Json = unknown;
type Schema = Record<string, Json>;

export interface GenerateOptions {
  /** Resolve a `$ref` to its target schema, or return undefined if unresolvable. */
  resolveRef?: (ref: string) => Json | undefined;
  /** Maximum recursion depth before terminating with a minimal value (F16-FR-07). */
  maxDepth?: number;
  /**
   * Which instance of a bulk run this is (F16-FR-10). `0` reproduces the
   * single-instance output exactly; higher values rotate enum/example/branch
   * choices and shift unconstrained scalars, so `generateMany` produces N
   * distinct documents rather than N copies of one.
   */
  variant?: number;
}

const DEFAULT_MAX_DEPTH = 5;
/**
 * How far past the depth cap minimal values may still nest (F16-FR-12). A
 * required property can only recurse so often before the schema has no finite
 * instance at all; past this, the bare terminating value ends generation.
 */
const MINIMAL_EXTRA_DEPTH = 32;
/**
 * How many schema nodes minimal mode may visit in one generation (F16-FR-12):
 * a schema whose required properties recurse more than once per level would
 * otherwise grow exponentially before {@link MINIMAL_EXTRA_DEPTH} stops it.
 */
const MINIMAL_NODE_BUDGET = 5000;

interface Ctx {
  resolveRef: (ref: string) => Json | undefined;
  maxDepth: number;
  variant: number;
  /** Past the depth cap: generate minimal values only (F16-FR-12). */
  minimal?: boolean;
  /** Nodes minimal mode may still visit, shared by the whole generation. */
  budget: { left: number };
}

function asSchema(v: Json): Schema | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Schema) : undefined;
}

/** Bare terminating value for a schema, used once even minimal values must stop (F16-FR-07). */
function minimalValue(schema: Schema | undefined): Json {
  const t = firstType(schema);
  switch (t) {
    case 'object': return {};
    case 'array': return [];
    case 'string': return '';
    case 'number':
    case 'integer': return 0;
    case 'boolean': return false;
    default: return null;
  }
}

function firstType(schema: Schema | undefined): string | undefined {
  if (!schema) { return undefined; }
  if (Array.isArray(schema.type)) { return schema.type.map(String)[0]; }
  if (typeof schema.type === 'string') { return schema.type; }
  if (asSchema(schema.properties) || schema.required) { return 'object'; }
  if (schema.items) { return 'array'; }
  return undefined;
}

/**
 * Generate a sample instance for `rootSchema`. Deterministic: repeated calls on
 * an identical schema produce identical output (F16-FR-09). Never throws.
 */
export function generateSample(rootSchema: Json, opts: GenerateOptions = {}): Json {
  const ctx: Ctx = {
    resolveRef: opts.resolveRef ?? (() => undefined),
    maxDepth: opts.maxDepth ?? DEFAULT_MAX_DEPTH,
    variant: Math.max(0, Math.trunc(opts.variant ?? 0)),
    budget: { left: MINIMAL_NODE_BUDGET },
  };
  return gen(rootSchema, ctx, 0);
}

function gen(node: Json, ctx: Ctx, depth: number): Json {
  // Boolean schemas: `true` accepts anything, `false` accepts nothing — both
  // are minimally satisfied here by `null`.
  if (typeof node === 'boolean') { return null; }
  const schema = asSchema(node);
  if (!schema) { return null; }

  // Value selection priority: const → examples[0] → default → enum[0] (F16-FR-03).
  if ('const' in schema) { return schema.const; }
  if (Array.isArray(schema.examples) && schema.examples.length) {
    return schema.examples[ctx.variant % schema.examples.length];
  }
  if ('default' in schema) { return schema.default; }
  if (Array.isArray(schema.enum) && schema.enum.length) {
    return schema.enum[ctx.variant % schema.enum.length];
  }

  // Past the depth cap (F16-FR-07/12) generation goes on in minimal mode —
  // arrays stop growing, a union prefers a branch that does not recurse, and
  // objects keep (as always) only their required properties plus what
  // `minProperties` needs — so a required recursive property still ends in a
  // valid instance. Should even that keep recursing — only a `$ref` can — the
  // bare terminating value of its target ends it, after a fixed depth or a
  // fixed number of nodes, whichever comes first.
  if (depth >= ctx.maxDepth && !ctx.minimal) { ctx = { ...ctx, minimal: true }; }
  if (ctx.minimal) { ctx.budget.left--; }

  // $ref (F16-FR-06).
  if (typeof schema.$ref === 'string') {
    const target = ctx.resolveRef(schema.$ref);
    if (target === undefined) { return null; }
    if (depth >= ctx.maxDepth + MINIMAL_EXTRA_DEPTH || ctx.budget.left <= 0) { return minimalValue(asSchema(target)); }
    return gen(target, ctx, depth + 1);
  }

  // Composition (F16-FR-05).
  if (Array.isArray(schema.allOf)) {
    const { allOf, ...rest } = schema;
    return gen(mergeAllOf([rest, ...allOf]), ctx, depth);
  }
  // F16-FR-11 — `if`/`then`: aim for the branch where the condition holds, by
  // generating against the base, the condition and its consequence together.
  if (asSchema(schema.if) && asSchema(schema.then)) {
    const { if: cond, then: consequence, else: _alternative, ...rest } = schema;
    return gen(mergeSchemas([rest, cond, consequence]), ctx, depth);
  }
  const branches = (schema.oneOf ?? schema.anyOf) as Json[] | undefined;
  if (Array.isArray(branches) && branches.length) {
    // Minimal mode (F16-FR-12) prefers a branch that does not recurse.
    const terminating = ctx.minimal ? branches.find(b => !(asSchema(b) && typeof asSchema(b)!.$ref === 'string')) : undefined;
    return gen(terminating ?? branches[ctx.variant % branches.length], ctx, depth);
  }

  const type = firstType(schema);
  switch (type) {
    case 'object': return genObject(schema, ctx, depth);
    case 'array': return genArray(schema, ctx, depth);
    case 'string': return genString(schema, ctx.variant);
    case 'number':
    case 'integer': return genNumber(schema, type === 'integer', ctx.variant);
    case 'boolean': return ctx.variant % 2 === 1;
    case 'null': return null;
    default: return null;
  }
}

/** Merge allOf members (F16-FR-05), defaulting to an object schema as before. */
function mergeAllOf(members: Json[]): Schema {
  const merged = mergeSchemas(members);
  if (merged.type === undefined) { merged.type = 'object'; }
  return merged;
}

/**
 * Merge subschemas best-effort: `properties` merge per name (recursively, so a
 * property constrained in two members keeps both constraints), `required`
 * unions, numeric lower bounds take the larger and upper bounds the smaller,
 * and any other keyword keeps its first value.
 */
function mergeSchemas(members: Json[]): Schema {
  const merged: Schema = {};
  const props: Record<string, Json> = {};
  const required: string[] = [];
  const LOWER = ['minimum', 'exclusiveMinimum', 'minLength', 'minItems', 'minProperties'];
  const UPPER = ['maximum', 'exclusiveMaximum', 'maxLength', 'maxItems', 'maxProperties'];
  for (const m of members) {
    const s = asSchema(m);
    if (!s) { continue; }
    const sp = asSchema(s.properties);
    if (sp) {
      for (const [name, sub] of Object.entries(sp)) {
        props[name] = name in props ? mergeSchemas([props[name], sub]) : sub;
      }
    }
    if (Array.isArray(s.required)) { required.push(...(s.required as string[]).filter(r => !required.includes(r))); }
    for (const [k, v] of Object.entries(s)) {
      if (k === 'properties' || k === 'required' || k === 'allOf') { continue; }
      if (k === 'type' && merged.type === 'object' && v !== 'object' && typeof v === 'string') { merged.type = v; continue; }
      if (typeof v === 'number' && typeof merged[k] === 'number') {
        if (LOWER.includes(k)) { merged[k] = Math.max(merged[k] as number, v); continue; }
        if (UPPER.includes(k)) { merged[k] = Math.min(merged[k] as number, v); continue; }
      }
      if (!(k in merged)) { merged[k] = v; }
    }
  }
  if (Object.keys(props).length) { merged.properties = props; }
  if (required.length) { merged.required = required; }
  return merged;
}

function genObject(schema: Schema, ctx: Ctx, depth: number): Json {
  const props = asSchema(schema.properties) ?? {};
  const required = new Set(Array.isArray(schema.required) ? schema.required.map(String) : []);
  const names = Object.keys(props);
  const minProps = typeof schema.minProperties === 'number' ? schema.minProperties : 0;

  const out: Record<string, Json> = {};
  // Required properties always; optional ones only to satisfy minProperties (F16-FR-04).
  const ordered = [...names.filter(n => required.has(n)), ...names.filter(n => !required.has(n))];
  for (const name of ordered) {
    if (!required.has(name) && Object.keys(out).length >= minProps) { break; }
    out[name] = gen(props[name], ctx, depth + 1);
  }
  // A required name the schema does not declare still has to be present.
  for (const name of required) {
    if (!(name in out)) { out[name] = gen(additionalSchema(schema), ctx, depth + 1); }
  }
  // F16-FR-11 — still short of minProperties: add undeclared properties when
  // the schema allows them, named to satisfy `propertyNames`' pattern.
  if (Object.keys(out).length < minProps && schema.additionalProperties !== false) {
    const namePattern = typeof asSchema(schema.propertyNames)?.pattern === 'string'
      ? asSchema(schema.propertyNames)!.pattern as string : undefined;
    for (let i = 1; Object.keys(out).length < minProps && i <= minProps + names.length; i++) {
      const name = extraPropertyName(namePattern, i);
      if (!(name in out)) { out[name] = gen(additionalSchema(schema), ctx, depth + 1); }
    }
  }
  return out;
}

/** The schema an undeclared property must satisfy. */
function additionalSchema(schema: Schema): Json {
  return asSchema(schema.additionalProperties) ?? true;
}

/** An undeclared property name, matching `pattern` when one is given. */
function extraPropertyName(pattern: string | undefined, i: number): string {
  if (pattern) {
    const base = patternSample(pattern);
    for (const candidate of [`${base}${i}`, `${base}_${i}`, base]) {
      if (safeTest(pattern, candidate)) { return candidate; }
    }
  }
  return `property${i}`;
}

function genArray(schema: Schema, ctx: Ctx, depth: number): Json {
  const min = typeof schema.minItems === 'number' ? schema.minItems : 0;
  const max = typeof schema.maxItems === 'number' ? schema.maxItems : Infinity;

  // Tuple items: positional subschemas (2020-12 `prefixItems`, or draft-07's
  // `items` array, whose rest is `additionalItems`).
  const tuple = Array.isArray(schema.prefixItems) ? schema.prefixItems : Array.isArray(schema.items) ? schema.items : undefined;
  const rest = Array.isArray(schema.prefixItems) ? schema.items ?? true
    : Array.isArray(schema.items) ? schema.additionalItems ?? true : schema.items ?? true;
  // F16-FR-11/13 — `contains` needs at least `minContains` (default 1) and at
  // most `maxContains` matching items, placed after the tuple positions.
  const contains = schema.contains;
  const minContains = typeof schema.minContains === 'number' ? schema.minContains : 1;
  const maxContains = typeof schema.maxContains === 'number' ? schema.maxContains : Infinity;
  const containsCount = contains === undefined ? 0 : Math.min(minContains, maxContains);
  // Every tuple position precedes the `contains` items; past the depth cap
  // (F16-FR-12) a tuple without them is cut to `minItems`, and a plain array
  // stops growing at `minItems` instead of producing one item.
  const tupleLength = tuple === undefined ? 0
    : containsCount > 0 ? tuple.length
      : Math.min(tuple.length, ctx.minimal ? min : tuple.length);
  const floor = ctx.minimal || tuple !== undefined ? min : Math.max(min, 1);
  const count = Math.min(Math.max(floor, tupleLength + containsCount), max);
  // F16-FR-11 — `uniqueItems`: each item takes its own variant, which rotates
  // enum/branch choices and shifts scalars, so the items differ.
  const unique = schema.uniqueItems === true;
  const out: Json[] = [];
  for (let i = 0; i < count; i++) {
    const itemCtx = unique ? { ...ctx, variant: ctx.variant * count + i } : ctx;
    let source: Json;
    if (tuple !== undefined && i < tuple.length) {
      source = tuple[i];
    } else if (i - tupleLength < containsCount) {
      source = asSchema(rest) ? mergeSchemas([rest, contains]) : contains;
    } else {
      source = rest;
    }
    out.push(gen(source, itemCtx, depth + 1));
  }
  return out;
}

function genString(schema: Schema, variant = 0): string {
  const format = typeof schema.format === 'string' ? schema.format : undefined;
  let value = formatSample(format);
  if (value === undefined) {
    value = typeof schema.pattern === 'string' ? patternSample(schema.pattern, variant) : 'string';
  }
  // Only vary a free-form string: a `format` or `pattern` value is already
  // shaped by a constraint a suffix would break, and the F16-FR-08 gate would
  // then drop the instance rather than emit it. (A pattern varies inside its
  // sampler instead.)
  if (variant > 0 && format === undefined && typeof schema.pattern !== 'string') {
    value = `${value}-${variant}`;
  }
  if (variant > 0 && format === 'uuid') {
    value = `00000000-0000-0000-0000-${String(variant).padStart(12, '0').slice(-12)}`;
  }
  const min = typeof schema.minLength === 'number' ? schema.minLength : 0;
  const max = typeof schema.maxLength === 'number' ? schema.maxLength : Infinity;
  while (value.length < min) { value += 'x'; }
  if (value.length > max) { value = value.slice(0, max); }
  return value;
}

function formatSample(format: string | undefined): string | undefined {
  switch (format) {
    case 'date-time': return '2020-01-01T00:00:00Z';
    case 'date': return '2020-01-01';
    case 'time': return '00:00:00';
    case 'email': return 'user@example.com';
    case 'hostname': return 'example.com';
    case 'uri':
    case 'uri-reference':
    case 'url': return 'https://example.com';
    case 'uuid': return '00000000-0000-0000-0000-000000000000';
    case 'ipv4': return '127.0.0.1';
    default: return undefined;
  }
}

function safeTest(pattern: string, value: string): boolean {
  try { return new RegExp(pattern, 'u').test(value); } catch { return false; }
}

/**
 * A string matching `pattern` (F16-FR-04/11): a small sampler for the regex
 * subset schemas use in practice — literals, escapes (`\d`, `\w`, `\s`,
 * escaped punctuation), `.`, character classes and ranges, groups with
 * alternation (first branch), and the quantifiers `?`, `*`, `+`, `{n}`,
 * `{n,m}` (minimum repetition, at least one for `*`). `variant` shifts the
 * characters chosen so a bulk run varies. Anything it cannot read, or a result
 * the real regex rejects, falls back to the pattern's literal prefix.
 */
function patternSample(pattern: string, variant = 0): string {
  const sampled = sampleRegex(pattern, variant);
  if (sampled !== undefined && safeTest(pattern, sampled)) { return sampled; }
  if (variant > 0) {
    const plain = sampleRegex(pattern, 0);
    if (plain !== undefined && safeTest(pattern, plain)) { return plain; }
  }
  const literal = /^\^?([A-Za-z0-9 _-]+)/.exec(pattern);
  return literal ? literal[1] : 'string';
}

const CLASS_SAMPLES: Record<string, string> = { d: '0123456789', w: 'abcxyz_019', s: ' ', D: 'a', W: '-', S: 'a' };

/** Parse and sample `pattern`, or `undefined` for syntax outside the subset. */
function sampleRegex(pattern: string, variant: number): string | undefined {
  let i = 0;
  let pick = variant;
  const choose = (chars: string): string => chars[(pick++) % chars.length];

  /** One atom's candidate characters/strings as a generator. */
  const atom = (): (() => string) | undefined => {
    const c = pattern[i];
    if (c === '(') {
      i++;
      if (pattern[i] === '?') {
        if (pattern[i + 1] !== ':') { return undefined; } // lookaround, named groups
        i += 2;
      }
      const alt = alternation(')');
      if (alt === undefined || pattern[i] !== ')') { return undefined; }
      i++;
      return alt;
    }
    if (c === '[') {
      i++;
      if (pattern[i] === '^') { return undefined; }
      let chars = '';
      while (i < pattern.length && pattern[i] !== ']') {
        let ch = pattern[i++];
        if (ch === '\\') {
          const e = pattern[i++];
          if (e in CLASS_SAMPLES) { chars += CLASS_SAMPLES[e]; continue; }
          ch = e;
        }
        if (pattern[i] === '-' && pattern[i + 1] && pattern[i + 1] !== ']') {
          const end = pattern[i + 1];
          i += 2;
          const from = ch.charCodeAt(0);
          const to = end.charCodeAt(0);
          if (to < from) { return undefined; }
          for (let k = from; k <= Math.min(to, from + 25); k++) { chars += String.fromCharCode(k); }
        } else {
          chars += ch;
        }
      }
      if (pattern[i] !== ']' || !chars) { return undefined; }
      i++;
      return () => choose(chars);
    }
    if (c === '\\') {
      const e = pattern[i + 1];
      i += 2;
      if (e === undefined) { return undefined; }
      if (e in CLASS_SAMPLES) { const chars = CLASS_SAMPLES[e]; return () => choose(chars); }
      if (/[0-9bBkpPu]/.test(e)) { return undefined; } // backrefs, boundaries, unicode classes
      if (e === 'n') { return () => '\n'; }
      if (e === 't') { return () => '\t'; }
      return () => e;
    }
    if (c === '.') { i++; return () => choose('abcxyz'); }
    if (c === undefined || '*+?{|)'.includes(c)) { return undefined; }
    i++;
    return () => c;
  };

  /** A sequence up to `|`, `stop`, or the end. */
  const sequence = (stop: string): (() => string) | undefined => {
    const parts: Array<() => string> = [];
    while (i < pattern.length && pattern[i] !== '|' && pattern[i] !== stop) {
      if (pattern[i] === '^' || pattern[i] === '$') { i++; continue; }
      const a = atom();
      if (!a) { return undefined; }
      let min = 1;
      let max = 1;
      const q = pattern[i];
      if (q === '?') { min = 0; max = 1; i++; }
      else if (q === '*') { min = 1; max = Infinity; i++; }
      else if (q === '+') { min = 1; max = Infinity; i++; }
      else if (q === '{') {
        const m = /^\{(\d+)(,(\d*))?\}/.exec(pattern.slice(i));
        if (!m) { return undefined; }
        min = Number(m[1]);
        max = m[2] === undefined ? min : m[3] === '' ? Infinity : Number(m[3]);
        i += m[0].length;
      }
      if (pattern[i] === '?') { i++; } // lazy quantifier
      if (min > 64 || max < min) { return undefined; }
      const times = min;
      parts.push(() => Array.from({ length: times }, () => a()).join(''));
    }
    return () => parts.map(p => p()).join('');
  };

  /** Alternatives separated by `|`; the first is used. */
  const alternation = (stop: string): (() => string) | undefined => {
    const first = sequence(stop);
    if (!first) { return undefined; }
    while (pattern[i] === '|') {
      i++;
      if (!sequence(stop)) { return undefined; }
    }
    return first;
  };

  const whole = alternation('');
  if (!whole || i !== pattern.length) { return undefined; }
  return whole();
}

function genNumber(schema: Schema, integer: boolean, variant = 0): number {
  const multipleOf = typeof schema.multipleOf === 'number' && schema.multipleOf > 0
    ? schema.multipleOf : undefined;
  // F16-FR-11 — the effective bounds: `exclusiveMinimum`/`Maximum` as numbers
  // (draft-06+) or as draft-04 booleans qualifying `minimum`/`maximum`.
  const lower = numericBound(schema, 'minimum', 'exclusiveMinimum');
  const upper = numericBound(schema, 'maximum', 'exclusiveMaximum');
  const step = multipleOf ?? 1;
  const fits = (v: number) =>
    (lower === undefined || (lower.exclusive ? v > lower.value : v >= lower.value))
    && (upper === undefined || (upper.exclusive ? v < upper.value : v <= upper.value));
  const align = (v: number, up: boolean): number => {
    if (multipleOf) { v = (up ? Math.ceil(v / multipleOf) : Math.floor(v / multipleOf)) * multipleOf; }
    if (integer) { v = up ? Math.ceil(v) : Math.floor(v); }
    return v;
  };

  let value: number;
  if (lower !== undefined) {
    value = align(lower.value, true);
    if (!fits(value)) { value = align(lower.value + (integer || multipleOf ? step : Math.min(1, upper ? (upper.value - lower.value) / 2 : 1)), true); }
  } else if (upper !== undefined && upper.value <= 0) {
    value = align(upper.value, false);
    if (!fits(value)) { value = align(upper.value - step, false); }
  } else {
    value = 0;
  }
  // Step through the legal range so a bulk run varies numbers (F16-FR-10),
  // wrapping at the upper bound so a bounded schema never overflows it.
  if (variant > 0) {
    const span = upper === undefined ? undefined : Math.floor((upper.value - value) / step) + 1;
    const shifted = value + step * (span && span > 0 ? variant % span : variant);
    if (fits(shifted)) { value = shifted; }
  }
  if (integer) { value = Math.ceil(value); }
  if (upper !== undefined && !fits(value)) { value = align(upper.exclusive ? upper.value - step : upper.value, false); }
  return value;
}

/** A bound from `plain` or `exclusive`, whichever is tighter. */
function numericBound(schema: Schema, plain: string, exclusive: string): { value: number; exclusive: boolean } | undefined {
  const p = typeof schema[plain] === 'number' ? schema[plain] as number : undefined;
  const e = schema[exclusive];
  if (typeof e === 'number') {
    const isMin = plain === 'minimum';
    if (p === undefined || (isMin ? e >= p : e <= p)) { return { value: e, exclusive: true }; }
    return { value: p, exclusive: false };
  }
  if (p === undefined) { return undefined; }
  return { value: p, exclusive: e === true };
}

// ── Ajv-gated public API (F16-FR-08) ─────────────────────────────────────────

export type GenerateResult =
  | { ok: true; value: Json }
  | { ok: false; errors: string[] };

/**
 * Generate a sample instance and validate it against the schema. Returns the
 * value only when it validates; otherwise the failing keyword paths, so the
 * caller can report an unsatisfiable/unsupported schema instead of emitting an
 * invalid document (F16-FR-08).
 */
type CompiledGate =
  | { ok: true; check: (value: Json) => string[] }
  | { ok: false; error: string };

/** Compile the F16-FR-08 gate once, so a bulk run pays for it a single time. */
function compileGate(rootSchema: Json): CompiledGate {
  try {
    // The F03 pipeline (F03-FR-15): the schema's own draft — so `prefixItems`
    // or a draft-04 boolean `exclusiveMinimum` is checked as written.
    // validateFormats:false — the format samples are illustrative, not
    // RFC-strict.
    const validate = compileSchema(rootSchema, { strict: false, allErrors: true, validateFormats: false });
    return {
      ok: true,
      check: (value: Json) => {
        if (validate(value)) { return []; }
        const errors = (validate.errors ?? []).map(
          e => `${e.instancePath || '(root)'} ${e.message ?? 'invalid'}`.trim(),
        );
        return errors.length ? errors : ['generated value did not validate'];
      },
    };
  } catch (e) {
    return { ok: false, error: `Cannot compile schema: ${(e as Error).message}` };
  }
}

export function generateAndValidate(rootSchema: Json, opts: GenerateOptions = {}): GenerateResult {
  const gate = compileGate(rootSchema);
  if (!gate.ok) { return { ok: false, errors: [gate.error] }; }
  const value = generateSample(rootSchema, opts);
  const errors = gate.check(value);
  return errors.length ? { ok: false, errors } : { ok: true, value };
}

// ── Bulk generation (F16-FR-10) ──────────────────────────────────────────────

export interface BulkResult {
  /** Instances that passed the gate, in generation order. */
  instances: Json[];
  requested: number;
  /** How many candidates the gate rejected (never emitted). */
  dropped: number;
  /** Distinct reasons candidates were dropped, for reporting the shortfall. */
  errors: string[];
}

/**
 * Generate `count` instances, each individually gated by F16-FR-08: a candidate
 * that does not validate is dropped and counted, never emitted. Variation comes
 * from the per-instance `variant` (enum/example/branch rotation, stepped
 * scalars), so the output is N distinct documents while staying deterministic
 * for a given schema and count (F16-FR-09).
 */
export function generateMany(rootSchema: Json, count: number, opts: GenerateOptions = {}): BulkResult {
  const requested = Math.max(0, Math.trunc(count));
  const gate = compileGate(rootSchema);
  if (!gate.ok) { return { instances: [], requested, dropped: requested, errors: [gate.error] }; }

  const instances: Json[] = [];
  const errors = new Set<string>();
  for (let i = 0; i < requested; i++) {
    const value = generateSample(rootSchema, { ...opts, variant: i });
    const problems = gate.check(value);
    if (problems.length) { problems.forEach(p => errors.add(p)); continue; }
    instances.push(value);
  }
  return { instances, requested, dropped: requested - instances.length, errors: [...errors] };
}

/** JSONL rendering of a bulk result — one instance per line (F16-FR-10). */
export function renderJsonl(instances: Json[]): string {
  return instances.map(i => JSON.stringify(i)).join('\n');
}
