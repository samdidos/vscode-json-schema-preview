// F22 — draft migration (pure, VS Code-free). Transforms a parsed JSON Schema
// between draft-07, 2019-09, and 2020-12 by rewriting the well-known keyword
// changes, and reports every change it made. Conservative like F15's diff:
// anything it cannot safely transform is left untouched. Never mutates input.

import { isObject } from './schemaPointer';

export type TargetDraft = '2020-12' | '2019-09' | 'draft-07';

interface MigrationChange {
  /** JSON-Pointer-ish path in the migrated output (`''` = root). */
  path: string;
  change: string;
  /** Advisory only: the schema content was not rewritten at this site. */
  kind?: 'note';
}

export interface MigrationResult {
  schema: unknown;
  changes: MigrationChange[];
}

export const META_SCHEMA: Record<TargetDraft, string> = {
  '2020-12': 'https://json-schema.org/draft/2020-12/schema',
  '2019-09': 'https://json-schema.org/draft/2019-09/schema',
  'draft-07': 'http://json-schema.org/draft-07/schema#',
};

const RANK: Record<TargetDraft, number> = { 'draft-07': 0, '2019-09': 1, '2020-12': 2 };

// Subschema-bearing keywords, by shape, so recursion reaches every nested schema
// (F22-FR-08). Single = a schema (or boolean); Array = a list of schemas;
// Map = an object whose values are schemas.
const SCHEMA_SINGLE = ['not', 'if', 'then', 'else', 'contains', 'propertyNames',
  'additionalProperties', 'additionalItems', 'unevaluatedProperties', 'unevaluatedItems'];
const SCHEMA_ARRAY = ['allOf', 'anyOf', 'oneOf', 'prefixItems'];
const SCHEMA_MAP = ['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas', 'dependencies'];

interface Ctx {
  target: TargetDraft;
  changes: MigrationChange[];
}

/** Migrate `schema` to `target` (F22-FR-01). Returns a new schema + change log. */
export function migrateSchema(schema: unknown, target: TargetDraft): MigrationResult {
  const ctx: Ctx = { target, changes: [] };
  const out = transform(schema, '', ctx, true);
  return { schema: out, changes: ctx.changes };
}

function record(ctx: Ctx, path: string, change: string): void {
  ctx.changes.push({ path: path || '(root)', change });
}

function transform(node: unknown, path: string, ctx: Ctx, isRoot: boolean): unknown {
  if (Array.isArray(node)) {
    return node.map((v, i) => transform(v, `${path}/${i}`, ctx, false));
  }
  if (!isObject(node)) { return node; }

  // Work on a shallow clone; keyword rewrites happen here, recursion after.
  let obj: Record<string, unknown> = { ...node };

  if (isRoot) { obj = setMetaSchema(obj, path, ctx); }

  for (const [keyword, supported] of [
    ['$recursiveRef', '2019-09'], ['$recursiveAnchor', '2019-09'],
    ['$dynamicRef', '2020-12'], ['$dynamicAnchor', '2020-12'],
  ] as const) {
    if (keyword in obj && ctx.target !== supported) {
      ctx.changes.push({
        path: `${path}/${keyword}`, kind: 'note',
        change: `${keyword} is not defined in ${ctx.target}; manual review required (left unchanged; pointer refers to migrated output).`,
      });
    }
  }

  obj = renameId(obj, path, ctx);
  obj = fixExclusiveBounds(obj, path, ctx);
  obj = migrateDefinitions(obj, path, ctx);
  obj = rewriteRef(obj, path, ctx);
  obj = migrateItems(obj, path, ctx);
  obj = migrateDependencies(obj, path, ctx);

  // Recurse into every subschema position (after this node's own renames, so we
  // descend into the renamed containers).
  for (const key of SCHEMA_SINGLE) {
    if (key in obj) { obj[key] = transform(obj[key], `${path}/${key}`, ctx, false); }
  }
  for (const key of SCHEMA_ARRAY) {
    if (Array.isArray(obj[key])) {
      obj[key] = (obj[key] as unknown[]).map((v, i) => transform(v, `${path}/${key}/${i}`, ctx, false));
    }
  }
  for (const key of SCHEMA_MAP) {
    if (isObject(obj[key])) {
      const src = obj[key] as Record<string, unknown>;
      const next: Record<string, unknown> = {};
      for (const k of Object.keys(src)) {
        // Draft-07 dependencies also accepts property-name arrays, not schemas.
        if (key === 'dependencies' && Array.isArray(src[k])) { setOwn(next, k, src[k]); continue; }
        setOwn(next, k, transform(src[k], `${path}/${key}/${pointerToken(k)}`, ctx, false));
      }
      obj[key] = next;
    }
  }
  // `items` may be a single schema or a tuple array — migrateItems already
  // reshaped it, so recurse over whatever shape remains.
  if ('items' in obj) { obj.items = transform(obj.items, `${path}/items`, ctx, false); }

  return obj;
}

function setMetaSchema(obj: Record<string, unknown>, path: string, ctx: Ctx): Record<string, unknown> {
  const want = META_SCHEMA[ctx.target];
  if (obj.$schema !== want) {
    record(ctx, path, `$schema set to ${ctx.target}`);
    // Drop any existing $schema before re-adding it first, so an old value
    // doesn't override `want` via the spread (it would if `...obj` ran last).
    const { $schema: _old, ...rest } = obj;
    return { $schema: want, ...rest };
  }
  return obj;
}

// F22-FR-03: draft-04 `id` → `$id`.
function renameId(obj: Record<string, unknown>, path: string, ctx: Ctx): Record<string, unknown> {
  if (typeof obj.id === 'string' && !('$id' in obj)) {
    const { id, ...rest } = obj;
    record(ctx, path, 'id renamed to $id');
    return { $id: id, ...rest };
  }
  return obj;
}

// F22-FR-04: draft-04 boolean exclusiveMinimum/Maximum → numeric form.
function fixExclusiveBounds(obj: Record<string, unknown>, path: string, ctx: Ctx): Record<string, unknown> {
  const out = { ...obj };
  for (const [flag, bound] of [['exclusiveMinimum', 'minimum'], ['exclusiveMaximum', 'maximum']] as const) {
    if (typeof out[flag] === 'boolean') {
      if (out[flag] === true && typeof out[bound] === 'number') {
        out[flag] = out[bound];
        delete out[bound];
        record(ctx, path, `${flag} converted to numeric form`);
      } else {
        delete out[flag];
        record(ctx, path, `boolean ${flag} dropped`);
      }
    }
  }
  return out;
}

// F22-FR-05: definitions ↔ $defs by target rank.
function migrateDefinitions(obj: Record<string, unknown>, path: string, ctx: Ctx): Record<string, unknown> {
  const wantDefs = RANK[ctx.target] >= RANK['2019-09'];
  if (wantDefs && isObject(obj.definitions) && !('$defs' in obj)) {
    const { definitions, ...rest } = obj;
    record(ctx, path, 'definitions renamed to $defs');
    return { ...rest, $defs: definitions };
  }
  if (!wantDefs && isObject(obj.$defs) && !('definitions' in obj)) {
    const { $defs, ...rest } = obj;
    record(ctx, path, '$defs renamed to definitions');
    return { ...rest, definitions: $defs };
  }
  return obj;
}

// F22-FR-05: keep local $ref pointers consistent with the definitions rename.
function rewriteRef(obj: Record<string, unknown>, path: string, ctx: Ctx): Record<string, unknown> {
  if (typeof obj.$ref !== 'string') { return obj; }
  const wantDefs = RANK[ctx.target] >= RANK['2019-09'];
  const ref = obj.$ref;
  let next = ref;
  if (wantDefs && ref.startsWith('#/definitions/')) {
    next = ref.replace('#/definitions/', '#/$defs/');
  } else if (!wantDefs && ref.startsWith('#/$defs/')) {
    next = ref.replace('#/$defs/', '#/definitions/');
  }
  if (next !== ref) {
    record(ctx, path, `$ref rewritten to ${next}`);
    return { ...obj, $ref: next };
  }
  return obj;
}

// F22-FR-06: tuple items ↔ prefixItems.
function migrateItems(obj: Record<string, unknown>, path: string, ctx: Ctx): Record<string, unknown> {
  const to2020 = ctx.target === '2020-12';
  if (to2020) {
    if (Array.isArray(obj.items)) {
      const out = { ...obj };
      out.prefixItems = out.items;
      delete out.items;
      if ('additionalItems' in out) {
        out.items = out.additionalItems;
        delete out.additionalItems;
        record(ctx, path, 'tuple items → prefixItems, additionalItems → items');
      } else {
        record(ctx, path, 'tuple items → prefixItems');
      }
      return out;
    }
    return obj;
  }
  // Downgrade: prefixItems → array items; a sibling schema `items` → additionalItems.
  if (Array.isArray(obj.prefixItems)) {
    const out = { ...obj };
    if ('items' in out && !Array.isArray(out.items)) {
      out.additionalItems = out.items;
    }
    out.items = out.prefixItems;
    delete out.prefixItems;
    record(ctx, path, 'prefixItems → tuple items');
    return out;
  }
  return obj;
}

// F22-FR-07: dependencies ↔ dependentRequired/dependentSchemas.
// F22-FR-14: merge into any target keyword already present instead of replacing
// it, combining (never dropping) entries that share a property name.
function migrateDependencies(obj: Record<string, unknown>, path: string, ctx: Ctx): Record<string, unknown> {
  const split = RANK[ctx.target] >= RANK['2019-09'];
  const sources = split ? ['dependencies'] : ['dependentRequired', 'dependentSchemas'];
  const targets = split ? ['dependentRequired', 'dependentSchemas'] : ['dependencies'];
  for (const source of sources) {
    if (source in obj && !isObject(obj[source])) {
      ctx.changes.push({
        path: `${path}/${source}`, kind: 'note',
        change: `${source} is not an object, so it could not be migrated; manual review required (left unchanged; pointer refers to migrated output).`,
      });
    }
  }
  if (!sources.some((k) => isObject(obj[k]))) { return obj; }

  const blocked = targets.find((k) => k in obj && !isObject(obj[k]));
  if (blocked) {
    ctx.changes.push({
      path: `${path}/${blocked}`, kind: 'note',
      change: `${blocked} is not an object, so ${sources.join('/')} could not be merged into it; manual review required (left unchanged; pointer refers to migrated output).`,
    });
    return obj;
  }

  const out: Record<string, unknown> = { ...obj };
  const merged: Record<string, Record<string, unknown>> = {};
  for (const k of targets) {
    merged[k] = isObject(obj[k]) ? { ...(obj[k] as Record<string, unknown>) } : {};
  }
  for (const source of sources) {
    if (!isObject(obj[source])) { continue; }
    for (const [name, value] of Object.entries(obj[source] as Record<string, unknown>)) {
      const target = split ? (Array.isArray(value) ? 'dependentRequired' : 'dependentSchemas') : 'dependencies';
      const into = merged[target];
      if (Object.prototype.hasOwnProperty.call(into, name)) {
        setOwn(into, name, combineDependency(into[name], value));
        record(ctx, `${path}/${target}/${pointerToken(name)}`,
          `${source} entry "${name}" combined with an existing ${target} entry`);
      } else {
        setOwn(into, name, value);
      }
    }
    delete out[source];
  }
  for (const k of targets) {
    if (Object.keys(merged[k]).length || k in obj) { out[k] = merged[k]; }
  }
  record(ctx, path, split
    ? 'dependencies split into dependentRequired/dependentSchemas'
    : 'dependentRequired/dependentSchemas merged into dependencies');
  return out;
}

// Define (never assign) a key, so a property named `__proto__` stays an own
// data property instead of replacing the object's prototype (F22-FR-01).
function setOwn(o: Record<string, unknown>, k: string, v: unknown): void {
  Object.defineProperty(o, k, { value: v, writable: true, enumerable: true, configurable: true });
}

function pointerToken(k: string): string {
  return k.replace(/~/g, '~0').replace(/\//g, '~1');
}

// Lossless combination of two dependency entries for the same property name:
// both must hold, so arrays union and anything else conjoins under allOf.
function combineDependency(existing: unknown, incoming: unknown): unknown {
  if (Array.isArray(existing) && Array.isArray(incoming)) {
    return [...new Set([...existing, ...incoming])];
  }
  const asSchema = (v: unknown): unknown => (Array.isArray(v) ? { required: v } : v);
  return { allOf: [asSchema(existing), asSchema(incoming)] };
}
