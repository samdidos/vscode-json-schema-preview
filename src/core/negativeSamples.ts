// F16-FR-14..16 — negative (invalid) sample generation. Starting from the
// valid sample F16 produces, each case breaks exactly one constraint at one
// location and is kept only when the validator rejects it for that keyword
// alone. Pure and VS Code-free, like the valid generator it builds on.

import { compileSchema } from './ajvFactory';
import { generateAndValidate, generateSample, type GenerateOptions } from './sampleDataGenerator';

type Json = unknown;
type Schema = Record<string, Json>;

/** One invalid instance and what it breaks (F16-FR-14). */
export interface NegativeCase {
  /** Human label: the keyword and where it lives, e.g. `minimum at #/properties/age/minimum`. */
  name: string;
  /** The keyword the instance breaks — the only keyword the validator reports. */
  keyword: string;
  /** Schema location of that keyword (JSON Pointer fragment). */
  schemaPath: string;
  /** Where in the instance the break is (JSON Pointer, `''` for the root). */
  instancePath: string;
  instance: Json;
}

/** A constraint that could not be broken in isolation, reported instead of emitted (F16-FR-15). */
interface SkippedConstraint {
  keyword: string;
  schemaPath: string;
  reason: string;
}

export type NegativeResult =
  | { ok: true; cases: NegativeCase[]; skipped: SkippedConstraint[] }
  | { ok: false; errors: string[] };

interface Candidate {
  keyword: string;
  detail?: string;
  schemaPath: string;
  instancePath: string;
  instance: Json;
}

const isObject = (v: Json): v is Schema => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const escape = (segment: string): string => segment.replace(/~/g, '~0').replace(/\//g, '~1');

/** Keywords no single-value mutation breaks reliably: reported as skipped when present. */
const UNSUPPORTED = ['contains', 'minContains', 'maxContains', 'not', 'dependentRequired', 'dependencies',
  'propertyNames', 'unevaluatedProperties', 'unevaluatedItems', 'dependentSchemas'];
/** Keywords whose subschemas are not explored: a break inside them is not isolated from the combinator. */
const COMBINATORS = ['allOf', 'anyOf', 'oneOf', 'if'];

function typesOf(schema: Schema): string[] | undefined {
  if (typeof schema.type === 'string') { return [schema.type]; }
  if (Array.isArray(schema.type) && schema.type.every(t => typeof t === 'string')) { return schema.type as string[]; }
  return undefined;
}

/** Return a copy of `root` with the value at `segments` replaced (or removed when `value` is undefined). */
function withValue(root: Json, segments: string[], update: (current: Json) => Json): Json {
  if (!segments.length) { return update(clone(root)); }
  const copy = clone(root);
  let parent = copy as Record<string, Json> | Json[];
  for (const segment of segments.slice(0, -1)) {
    parent = (parent as Record<string, Json>)[segment] as Record<string, Json>;
  }
  const last = segments[segments.length - 1];
  (parent as Record<string, Json>)[last] = update((parent as Record<string, Json>)[last]);
  return copy;
}

function numberOr(v: Json, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

interface Mutation { keyword: string; detail?: string; make: (v: Json) => Json }

/** The mutations that each try to break one keyword of `schema` at the value `value`. */
function mutations(schema: Schema, value: Json, schemaPath: string, ctx: Walk): Mutation[] {
  const out: Mutation[] = [];
  const types = typesOf(schema);

  if (types) {
    const allowed = new Set(types.flatMap(t => (t === 'number' ? ['number', 'integer'] : [t])));
    const pick: Array<[string, Json]> = [['string', 'not a valid value'], ['integer', 7], ['boolean', true],
      ['null', null], ['object', {}], ['array', []]];
    const wrong = pick.find(([t]) => !allowed.has(t) && !(t === 'integer' && allowed.has('number')));
    if (wrong) { out.push({ keyword: 'type', make: () => clone(wrong[1]) }); }
  }
  if (Array.isArray(schema.enum) && schema.enum.length) {
    const first = schema.enum[0];
    const taken = new Set(schema.enum.map(e => JSON.stringify(e)));
    const candidates: Json[] = typeof first === 'string' ? [`${first}-not-allowed`, 'not-allowed']
      : typeof first === 'number' ? [Math.max(...schema.enum.filter((e): e is number => typeof e === 'number')) + 1]
      : typeof first === 'boolean' ? [!first]
      : [];
    const free = candidates.find(c => !taken.has(JSON.stringify(c)));
    if (free !== undefined) { out.push({ keyword: 'enum', make: () => free }); }
    else { ctx.skip('enum', `${schemaPath}/enum`, 'no value of the same type lies outside this enum'); }
  }
  if ('const' in schema) {
    const c = schema.const;
    const other = typeof c === 'string' ? `${c}-other` : typeof c === 'number' ? c + 1 : typeof c === 'boolean' ? !c : undefined;
    if (other !== undefined) { out.push({ keyword: 'const', make: () => other }); }
  }

  if (typeof value === 'string') {
    const min = numberOr(schema.minLength, 0);
    if (min > 0) { out.push({ keyword: 'minLength', make: v => [...String(v)].slice(0, min - 1).join('') }); }
    if (typeof schema.maxLength === 'number') {
      const max = schema.maxLength;
      out.push({ keyword: 'maxLength', make: v => {
        const chars = [...String(v)];
        const pad = chars.length ? chars[chars.length - 1] : 'x';
        while (chars.length <= max) { chars.push(pad); }
        return chars.join('');
      } });
    }
    if (typeof schema.pattern === 'string') {
      out.push({ keyword: 'pattern', make: v => '!'.repeat(Math.max(1, [...String(v)].length)) });
    }
    if (typeof schema.format === 'string') {
      ctx.skip('format', `${schemaPath}/format`, 'formats are annotations for the validation gate, so no value breaks one');
    }
  }

  if (typeof value === 'number') {
    const step = typeof schema.multipleOf === 'number' && schema.multipleOf > 0 ? schema.multipleOf : 1;
    const draft4Min = schema.exclusiveMinimum === true;
    const draft4Max = schema.exclusiveMaximum === true;
    if (typeof schema.minimum === 'number') {
      const m = schema.minimum;
      // Draft-04's boolean form is reported under the exclusive keyword.
      out.push(draft4Min ? { keyword: 'exclusiveMinimum', make: () => m } : { keyword: 'minimum', make: () => m - step });
    }
    if (typeof schema.maximum === 'number') {
      const m = schema.maximum;
      out.push(draft4Max ? { keyword: 'exclusiveMaximum', make: () => m } : { keyword: 'maximum', make: () => m + step });
    }
    if (typeof schema.exclusiveMinimum === 'number') {
      const m = schema.exclusiveMinimum;
      out.push({ keyword: 'exclusiveMinimum', make: () => m });
    }
    if (typeof schema.exclusiveMaximum === 'number') {
      const m = schema.exclusiveMaximum;
      out.push({ keyword: 'exclusiveMaximum', make: () => m });
    }
    if (typeof schema.multipleOf === 'number' && schema.multipleOf > 0) {
      const m = schema.multipleOf;
      out.push({ keyword: 'multipleOf', make: v => (m > 1 && Number.isInteger(m) ? Number(v) + 1 : Number(v) + m / 2) });
    }
  }

  if (Array.isArray(value)) {
    const min = numberOr(schema.minItems, 0);
    if (min > 0) { out.push({ keyword: 'minItems', make: v => (v as Json[]).slice(0, min - 1) }); }
    if (typeof schema.maxItems === 'number') {
      const max = schema.maxItems;
      out.push({ keyword: 'maxItems', make: v => {
        const items = [...(v as Json[])];
        for (let i = 0; items.length <= max; i++) { items.push(ctx.itemFor(schema, items.length, i + 1)); }
        return items;
      } });
    }
    if (schema.uniqueItems === true) {
      out.push({ keyword: 'uniqueItems', make: v => {
        const items = [...(v as Json[])];
        if (items.length >= 2) { items[1] = clone(items[0]); } else if (items.length === 1) { items.push(clone(items[0])); }
        return items;
      } });
    }
  }

  if (isObject(value)) {
    const declared = isObject(schema.properties) ? schema.properties : {};
    const required = Array.isArray(schema.required) ? schema.required.filter((r): r is string => typeof r === 'string') : [];
    for (const name of required) {
      if (name in value) {
        out.push({ keyword: 'required', detail: `without "${name}"`, make: v => { const o = { ...(v as Schema) }; delete o[name]; return o; } });
      }
    }
    if (schema.additionalProperties === false) {
      const name = freeName(declared, value, schema);
      out.push({ keyword: 'additionalProperties', detail: `with "${name}"`, make: v => ({ ...(v as Schema), [name]: 'unexpected' }) });
    }
    if (typeof schema.minProperties === 'number' && schema.minProperties > 0) {
      const optional = Object.keys(value).filter(k => !required.includes(k));
      if (Object.keys(value).length === schema.minProperties && optional.length) {
        const drop = optional[optional.length - 1];
        out.push({ keyword: 'minProperties', make: v => { const o = { ...(v as Schema) }; delete o[drop]; return o; } });
      }
    }
    if (typeof schema.maxProperties === 'number') {
      const max = schema.maxProperties;
      out.push({ keyword: 'maxProperties', make: v => {
        const o = { ...(v as Schema) };
        const optional = Object.keys(declared).filter(k => !(k in o));
        for (const k of optional) { if (Object.keys(o).length > max) { break; } o[k] = ctx.sampleOf(declared[k]); }
        for (let i = 1; Object.keys(o).length <= max; i++) { o[freeName(declared, o, schema, i)] = 'extra'; }
        return o;
      } });
    }
  }
  return out;
}

/** A property name neither declared nor matched by `patternProperties`. */
function freeName(declared: Schema, value: Schema, schema: Schema, n = 0): string {
  const patterns = isObject(schema.patternProperties) ? Object.keys(schema.patternProperties) : [];
  for (let i = n; ; i++) {
    const name = i === 0 ? 'unexpectedProperty' : `unexpectedProperty${i}`;
    if (name in declared || name in value) { continue; }
    if (patterns.some(p => { try { return new RegExp(p, 'u').test(name); } catch { return true; } })) { continue; }
    return name;
  }
}

interface Walk {
  skip(keyword: string, schemaPath: string, reason: string): void;
  itemFor(schema: Schema, index: number, variant: number): Json;
  sampleOf(schema: Json): Json;
}

/**
 * Generate negative instances for `rootSchema` (F16-FR-14/15): each candidate
 * breaks one keyword of the valid sample and is kept only when the validator
 * rejects it and every error it reports is for that keyword. Deterministic.
 */
export function generateNegatives(rootSchema: Json, opts: GenerateOptions = {}): NegativeResult {
  const base = generateAndValidate(rootSchema, { ...opts, variant: 0 });
  if (!base.ok) { return { ok: false, errors: base.errors }; }

  let validate: ReturnType<typeof compileSchema>;
  try {
    validate = compileSchema(rootSchema, { strict: false, allErrors: true, validateFormats: false });
  } catch (e) {
    return { ok: false, errors: [`Cannot compile schema: ${(e as Error).message}`] };
  }

  const resolveRef = opts.resolveRef ?? (() => undefined);
  const skipped: SkippedConstraint[] = [];
  const skippedKeys = new Set<string>();
  const ctx: Walk = {
    skip(keyword, schemaPath, reason) {
      const key = `${schemaPath}|${keyword}`;
      if (!skippedKeys.has(key)) { skippedKeys.add(key); skipped.push({ keyword, schemaPath, reason }); }
    },
    itemFor(schema, index, variant) {
      const prefix = Array.isArray(schema.prefixItems) ? schema.prefixItems : undefined;
      const itemSchema = prefix && index < prefix.length ? prefix[index] : schema.items;
      return itemSchema === undefined ? null : generateSample(itemSchema, { ...opts, variant });
    },
    sampleOf(schema) {
      return generateSample(schema, { ...opts, variant: 0 });
    },
  };

  const candidates: Candidate[] = [];
  const visit = (node: Json, schemaPath: string, segments: string[], value: Json, depth: number): void => {
    if (depth > 32 || !isObject(node)) { return; }
    const instancePath = segments.map(s => `/${escape(s)}`).join('');
    if (typeof node.$ref === 'string') {
      const target = resolveRef(node.$ref);
      const refPath = node.$ref.startsWith('#') ? node.$ref : `${node.$ref.includes('#') ? node.$ref : `${node.$ref}#`}`;
      if (target === undefined) { ctx.skip('$ref', `${schemaPath}/$ref`, `cannot resolve "${node.$ref}"`); }
      else { visit(target, refPath, segments, value, depth + 1); }
    }
    for (const keyword of COMBINATORS) {
      if (keyword in node) { ctx.skip(keyword, `${schemaPath}/${keyword}`, 'a break inside a combinator is not isolated from it, so its subschemas are not explored'); }
    }
    for (const keyword of UNSUPPORTED) {
      if (keyword in node) { ctx.skip(keyword, `${schemaPath}/${keyword}`, 'no single mutation breaks this keyword alone'); }
    }
    for (const m of mutations(node, value, schemaPath, ctx)) {
      // Draft-04 boolean exclusives live beside minimum/maximum; point at the bound.
      const at = m.keyword.startsWith('exclusive') && typeof node[m.keyword] === 'boolean'
        ? (m.keyword === 'exclusiveMinimum' ? 'minimum' : 'maximum')
        : m.keyword;
      candidates.push({
        keyword: m.keyword,
        detail: m.detail,
        schemaPath: `${schemaPath}/${at}`,
        instancePath,
        instance: withValue(base.value, segments, m.make),
      });
    }
    if (isObject(value) && isObject(node.properties)) {
      for (const [name, sub] of Object.entries(node.properties)) {
        if (name in value) { visit(sub, `${schemaPath}/properties/${escape(name)}`, [...segments, name], value[name], depth + 1); }
      }
    }
    if (Array.isArray(value)) {
      const prefix = Array.isArray(node.prefixItems) ? node.prefixItems : Array.isArray(node.items) ? node.items : [];
      const prefixKey = Array.isArray(node.prefixItems) ? 'prefixItems' : 'items';
      prefix.forEach((sub, i) => {
        if (i < value.length) { visit(sub, `${schemaPath}/${prefixKey}/${i}`, [...segments, String(i)], value[i], depth + 1); }
      });
      if (isObject(node.items) && value.length > prefix.length) {
        visit(node.items, `${schemaPath}/items`, [...segments, String(prefix.length)], value[prefix.length], depth + 1);
      }
    }
  };
  const rootPath = '#';
  visit(rootSchema, rootPath, [], base.value, 0);

  const cases: NegativeCase[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const key = `${candidate.keyword}|${JSON.stringify(candidate.instance)}`;
    if (seen.has(key)) { continue; }
    const reason = isolationFailure(validate, candidate);
    if (reason) { ctx.skip(candidate.keyword, candidate.schemaPath, reason); continue; }
    seen.add(key);
    cases.push({
      name: `${candidate.keyword} at ${candidate.schemaPath}${candidate.detail ? ` ${candidate.detail}` : ''}`,
      keyword: candidate.keyword,
      schemaPath: candidate.schemaPath,
      instancePath: candidate.instancePath,
      instance: candidate.instance,
    });
  }
  return { ok: true, cases, skipped };
}

/** Why a candidate is not an isolated break of its keyword, or undefined when it is (F16-FR-15). */
function isolationFailure(validate: ReturnType<typeof compileSchema>, candidate: Candidate): string | undefined {
  if (validate(candidate.instance)) { return 'the mutated instance is still valid'; }
  const keywords = [...new Set((validate.errors ?? []).map(e => e.keyword))];
  if (keywords.length === 1 && keywords[0] === candidate.keyword) { return undefined; }
  return `breaking it also breaks ${keywords.filter(k => k !== candidate.keyword).map(k => `"${k}"`).join(', ') || 'nothing it names'}`;
}

/**
 * F16-FR-16 — negative cases as an F29 test suite: each case in `invalid`,
 * its `errors` pre-filled with the keyword it breaks.
 */
export function negativeSuite(schemaRef: string, cases: NegativeCase[]): Record<string, Json> {
  return {
    schema: schemaRef,
    description: 'Generated invalid cases: each breaks exactly one constraint.',
    invalid: cases.map(c => ({ name: c.name, instance: c.instance, errors: [c.keyword] })),
  };
}
