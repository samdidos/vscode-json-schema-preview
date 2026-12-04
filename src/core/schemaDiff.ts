// F15 — schema diff & breaking-change classification. Pure and VS Code-free:
// walks two parsed schemas structurally (order-insensitive) and classifies each
// change for instance-document compatibility. Rule-based and conservative —
// anything the rules cannot reason about is reported as `unclassified`, never
// dropped (F15-FR-08). The command layer supplies the two versions and renders.

import { isObject, parseJsonPointer, resolvePointer } from './schemaPointer';
import { escapePointerToken } from './refCompletion';

export type DiffKind = 'breaking' | 'non-breaking' | 'informational' | 'unclassified';

export interface DiffEntry {
  path: string; // JSON Pointer to the change site
  kind: DiffKind;
  change: string;
  oldValue?: unknown;
  newValue?: unknown;
}

const META_KEYWORDS = new Set([
  'title', 'description', 'examples', 'default', '$comment',
  'deprecated', 'readOnly', 'writeOnly', '$id', '$schema', '$anchor',
]);

// Keywords whose value is itself a schema → recurse. (`additionalProperties` /
// `additionalItems` are handled specially since they are often booleans.)
const SCHEMA_KEYWORDS = new Set([
  'items', 'contains', 'not', 'if', 'then', 'else',
  'propertyNames', 'unevaluatedItems', 'unevaluatedProperties',
]);
// Keywords whose value is a map of schemas → recurse per key.
const SCHEMA_MAP_KEYWORDS = new Set(['properties', 'patternProperties', '$defs', 'definitions']);

/** The two roots a walk compares, for resolving local `$ref`s (F15-FR-12). */
interface Ctx {
  oldRoot: unknown;
  newRoot: unknown;
  /** Pairs of local references already followed — a cycle guard. */
  followed: Set<string>;
  /** Every `$ref` string in the new schema, collected on first use. */
  newRefs?: Set<string>;
}

function collectRefs(node: unknown, into: Set<string>, depth = 0): Set<string> {
  if (depth > 128 || node === null || typeof node !== 'object') { return into; }
  if (Array.isArray(node)) { node.forEach(n => collectRefs(n, into, depth + 1)); return into; }
  for (const [k, v] of Object.entries(node)) {
    if (k === '$ref' && typeof v === 'string') { into.add(v); }
    else if (k !== 'enum' && k !== 'const' && k !== 'default' && k !== 'examples') { collectRefs(v, into, depth + 1); }
  }
  return into;
}

/** The fragment a same-document `$ref` uses for the JSON Pointer `path`. */
function refTo(path: string): string {
  return `#${path.split('/').map(escapePointerToken).join('/')}`;
}

/** Order-insensitive deep equality (F15-FR-04). */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) { return true; }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  if (isObject(a) && isObject(b)) {
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every(k => k in b && deepEqual(a[k], b[k]));
  }
  return false;
}

/** Compare two schemas and return classified change entries. Never throws. */
export function diffSchemas(oldSchema: unknown, newSchema: unknown): DiffEntry[] {
  const out: DiffEntry[] = [];
  try {
    walk('', oldSchema, newSchema, out, { oldRoot: oldSchema, newRoot: newSchema, followed: new Set() });
  } catch {
    out.push({ path: '', kind: 'unclassified', change: 'comparison failed' });
  }
  return out;
}

/** The target of a same-document `$ref` (`#…`) in `root`, or `undefined`. */
function localTarget(root: unknown, ref: unknown): unknown {
  if (typeof ref !== 'string' || !ref.startsWith('#')) { return undefined; }
  return resolvePointer(root, parseJsonPointer(ref));
}

/** A node that is only a `$ref` (annotations aside) — it means exactly its target. */
function isPureRef(node: Record<string, unknown>): boolean {
  return typeof node.$ref === 'string' && Object.keys(node).every(k => k === '$ref' || META_KEYWORDS.has(k));
}

/**
 * F15-FR-12 — when either side is a pure local `$ref` and the two differ, the
 * comparison is between what they *mean*: each is replaced by its target, so
 * extracting a subschema to `$defs` (F30) is not a change, and pointing a
 * reference at a different definition is classified by how the targets differ.
 * Returns `true` when it handled the pair.
 */
function compareThroughRefs(path: string, o: Record<string, unknown>, n: Record<string, unknown>, out: DiffEntry[], ctx: Ctx): boolean {
  const oRef = isPureRef(o) ? o.$ref as string : undefined;
  const nRef = isPureRef(n) ? n.$ref as string : undefined;
  if (oRef === undefined && nRef === undefined) { return false; }
  if (oRef !== undefined && oRef === nRef) { return false; }
  const ot = oRef === undefined ? o : localTarget(ctx.oldRoot, oRef);
  const nt = nRef === undefined ? n : localTarget(ctx.newRoot, nRef);
  if (ot === undefined || nt === undefined) { return false; }
  const key = `${oRef ?? path}|${nRef ?? path}`;
  if (ctx.followed.has(key)) { return true; }
  ctx.followed.add(key);
  walk(path, ot, nt, out, ctx);
  return true;
}

function walk(path: string, o: unknown, n: unknown, out: DiffEntry[], ctx: Ctx): void {
  if (deepEqual(o, n)) { return; }
  if (isObject(o) && isObject(n) && compareThroughRefs(path, o, n, out, ctx)) { return; }
  if (!isObject(o) || !isObject(n)) {
    out.push({ path: path || '(root)', kind: 'unclassified', change: 'schema replaced', oldValue: o, newValue: n });
    return;
  }
  const keys = new Set([...Object.keys(o), ...Object.keys(n)]);
  const closedNew = n.additionalProperties === false;
  for (const k of keys) {
    const ov = o[k];
    const nv = n[k];
    if (deepEqual(ov, nv)) { continue; }
    classifyKeyword(path, k, ov, nv, closedNew, out, ctx);
  }
}

function classifyKeyword(
  path: string, key: string, ov: unknown, nv: unknown, closedNew: boolean, out: DiffEntry[], ctx: Ctx,
): void {
  const at = `${path}/${key}`;
  const push = (kind: DiffKind, change: string) => out.push({ path: at, kind, change, oldValue: ov, newValue: nv });

  if (META_KEYWORDS.has(key)) { push('informational', `${key} changed`); return; }

  if (SCHEMA_KEYWORDS.has(key)) {
    walk(at, ov, nv, out, ctx);
    return;
  }
  if (SCHEMA_MAP_KEYWORDS.has(key)) {
    diffSchemaMap(at, key, closedNew, ov, nv, out, ctx);
    return;
  }

  switch (key) {
    case 'type': return diffType(at, ov, nv, out);
    case 'required': return diffRequired(at, ov, nv, out);
    case 'enum': return diffEnum(at, ov, nv, out);
    case 'const':
      // F15-FR-13 — absent means unconstrained.
      return void (nv === undefined
        ? push('non-breaking', 'const removed')
        : push('breaking', ov === undefined ? 'const added' : 'const value changed'));
    case '$ref': {
      // F15-FR-12 — a local reference beside other keywords: compare what the
      // two references point at. Anything else (external, unresolvable, added
      // or removed) cannot be reasoned about.
      const ot = localTarget(ctx.oldRoot, ov);
      const nt = localTarget(ctx.newRoot, nv);
      if (ot === undefined || nt === undefined) { return void push('unclassified', '$ref changed'); }
      const pair = `${String(ov)}|${String(nv)}`;
      if (!ctx.followed.has(pair)) {
        ctx.followed.add(pair);
        walk(path, ot, nt, out, ctx);
      }
      return;
    }
    case 'dependentRequired':
      return diffDependentRequired(at, ov, nv, out);
    case 'dependentSchemas':
      return diffDependentSchemas(at, ov, nv, out, ctx);
    case 'dependencies':
      return diffDependencies(at, ov, nv, out, ctx);
    case 'additionalProperties':
    case 'additionalItems':
      return diffAdditional(at, ov, nv, out, ctx);
    case 'minimum': case 'exclusiveMinimum': case 'minLength':
    case 'minItems': case 'minProperties': case 'minContains':
      return diffBound(at, 'min', ov, nv, out);
    case 'maximum': case 'exclusiveMaximum': case 'maxLength':
    case 'maxItems': case 'maxProperties': case 'maxContains':
      return diffBound(at, 'max', ov, nv, out);
    case 'multipleOf':
      return void (nv === undefined
        ? push('non-breaking', 'multipleOf removed')
        : push('breaking', ov === undefined ? 'multipleOf added' : 'multipleOf changed'));
    case 'pattern':
      return void (nv === undefined
        ? push('non-breaking', 'pattern removed')
        : push('breaking', ov === undefined ? 'pattern added' : 'pattern changed'));
    case 'uniqueItems':
      return void (nv === true && ov !== true
        ? push('breaking', 'uniqueItems enabled')
        : push('non-breaking', 'uniqueItems relaxed'));
    case 'allOf':
      return diffAllOf(at, ov, nv, out);
    case 'oneOf': case 'anyOf':
      return diffOneAnyOf(at, key, ov, nv, out);
    default:
      // Unknown/extension keyword → informational (F15-FR-07).
      return void push('informational', `${key} changed`);
  }
}

function toArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : v === undefined ? [] : [v];
}

function diffType(at: string, ov: unknown, nv: unknown, out: DiffEntry[]): void {
  // F15-FR-13 — an absent `type` accepts every type.
  if (ov === undefined) {
    out.push({ path: at, kind: 'breaking', change: 'type constraint added', oldValue: ov, newValue: nv });
    return;
  }
  if (nv === undefined) {
    out.push({ path: at, kind: 'non-breaking', change: 'type constraint removed', oldValue: ov, newValue: nv });
    return;
  }
  const oldTypes = new Set(toArray(ov).map(String));
  const newTypes = new Set(toArray(nv).map(String));
  // Every integer is a number, so `integer` → `number` widens (F15-FR-13).
  const covered = (t: string) => newTypes.has(t) || (t === 'integer' && newTypes.has('number'));
  const removed = [...oldTypes].filter(t => !covered(t));
  const added = [...newTypes].filter(t => !oldTypes.has(t));
  if (removed.length) {
    out.push({ path: at, kind: 'breaking', change: `type(s) removed: ${removed.join(', ')}`, oldValue: ov, newValue: nv });
  }
  if (added.length && !removed.length) {
    out.push({ path: at, kind: 'non-breaking', change: `type(s) added: ${added.join(', ')}`, oldValue: ov, newValue: nv });
  }
}

function diffRequired(at: string, ov: unknown, nv: unknown, out: DiffEntry[]): void {
  const oldR = new Set(toArray(ov).map(String));
  const newR = new Set(toArray(nv).map(String));
  const added = [...newR].filter(x => !oldR.has(x));
  const removed = [...oldR].filter(x => !newR.has(x));
  if (added.length) {
    out.push({ path: at, kind: 'breaking', change: `required added: ${added.join(', ')}`, oldValue: ov, newValue: nv });
  }
  if (removed.length) {
    out.push({ path: at, kind: 'non-breaking', change: `required removed: ${removed.join(', ')}`, oldValue: ov, newValue: nv });
  }
}

function diffEnum(at: string, ov: unknown, nv: unknown, out: DiffEntry[]): void {
  // F15-FR-13 — an absent `enum` allows every value.
  if (ov === undefined) {
    out.push({ path: at, kind: 'breaking', change: 'enum added', oldValue: ov, newValue: nv });
    return;
  }
  if (nv === undefined) {
    out.push({ path: at, kind: 'non-breaking', change: 'enum removed', oldValue: ov, newValue: nv });
    return;
  }
  const oldV = toArray(ov);
  const newV = toArray(nv);
  const removed = oldV.filter(x => !newV.some(y => deepEqual(x, y)));
  const added = newV.filter(x => !oldV.some(y => deepEqual(x, y)));
  if (removed.length) {
    out.push({ path: at, kind: 'breaking', change: `enum value(s) removed`, oldValue: ov, newValue: nv });
  }
  if (added.length && !removed.length) {
    out.push({ path: at, kind: 'non-breaking', change: `enum value(s) added`, oldValue: ov, newValue: nv });
  }
}

function diffAdditional(at: string, ov: unknown, nv: unknown, out: DiffEntry[], ctx: Ctx): void {
  // Object-valued additionalProperties → recurse as a schema.
  if (isObject(ov) && isObject(nv)) { walk(at, ov, nv, out, ctx); return; }
  const wasOpen = ov !== false; // absent or true
  const nowClosed = nv === false;
  if (wasOpen && nowClosed) {
    out.push({ path: at, kind: 'breaking', change: 'additional items/properties disallowed', oldValue: ov, newValue: nv });
  } else if (ov === false && nv !== false) {
    out.push({ path: at, kind: 'non-breaking', change: 'additional items/properties allowed', oldValue: ov, newValue: nv });
  } else {
    out.push({ path: at, kind: 'unclassified', change: 'additionalProperties/Items changed', oldValue: ov, newValue: nv });
  }
}

function diffBound(at: string, kind: 'min' | 'max', ov: unknown, nv: unknown, out: DiffEntry[]): void {
  const on = typeof ov === 'number' ? ov : undefined;
  const nn = typeof nv === 'number' ? nv : undefined;
  const push = (k: DiffKind, change: string) => out.push({ path: at, kind: k, change, oldValue: ov, newValue: nv });
  if (nn === undefined) { push('non-breaking', 'bound removed'); return; }
  if (on === undefined) { push('breaking', 'bound added'); return; }
  if (kind === 'min') {
    push(nn > on ? 'breaking' : 'non-breaking', nn > on ? 'lower bound raised' : 'lower bound lowered');
  } else {
    push(nn < on ? 'breaking' : 'non-breaking', nn < on ? 'upper bound lowered' : 'upper bound raised');
  }
}

/**
 * Classifies a change in an array-valued composition keyword (`allOf`,
 * `oneOf`/`anyOf`) purely by branch count. `allOf` narrows the set of valid
 * instances as branches are added (so adding is breaking, removing is not);
 * `oneOf`/`anyOf` widens it (so removing is breaking, adding is not) — hence
 * `addedKind`/`removedKind` are swapped between the two callers below.
 */
function diffBranchCount(
  at: string,
  label: string,
  ov: unknown,
  nv: unknown,
  out: DiffEntry[],
  addedKind: DiffKind,
  removedKind: DiffKind,
): void {
  const oldLen = Array.isArray(ov) ? ov.length : 0;
  const newLen = Array.isArray(nv) ? nv.length : 0;
  if (newLen > oldLen) {
    out.push({ path: at, kind: addedKind, change: `${label} branch added`, oldValue: ov, newValue: nv });
  } else if (newLen < oldLen) {
    out.push({ path: at, kind: removedKind, change: `${label} branch removed`, oldValue: ov, newValue: nv });
  } else {
    out.push({ path: at, kind: 'unclassified', change: `${label} branches changed`, oldValue: ov, newValue: nv });
  }
}

function diffAllOf(at: string, ov: unknown, nv: unknown, out: DiffEntry[]): void {
  diffBranchCount(at, 'allOf', ov, nv, out, 'breaking', 'non-breaking');
}

function diffOneAnyOf(at: string, key: string, ov: unknown, nv: unknown, out: DiffEntry[]): void {
  // F15-FR-13 — introducing the keyword constrains a schema that had none;
  // dropping it removes the constraint.
  if (ov === undefined) {
    out.push({ path: at, kind: 'breaking', change: `${key} added`, oldValue: ov, newValue: nv });
    return;
  }
  if (nv === undefined) {
    out.push({ path: at, kind: 'non-breaking', change: `${key} removed`, oldValue: ov, newValue: nv });
    return;
  }
  // A new `oneOf` branch can overlap an existing one, and an instance that
  // then matches both fails `oneOf` — so it is not provably safe.
  diffBranchCount(at, key, ov, nv, out, key === 'anyOf' ? 'non-breaking' : 'unclassified', 'breaking');
}

/** `dependentRequired`: a new dependency (or a name added to one) narrows. */
function diffDependentRequired(at: string, ov: unknown, nv: unknown, out: DiffEntry[]): void {
  const oldMap = isObject(ov) ? ov : {};
  const newMap = isObject(nv) ? nv : {};
  for (const name of new Set([...Object.keys(oldMap), ...Object.keys(newMap)])) {
    if (deepEqual(oldMap[name], newMap[name])) { continue; }
    diffRequired(`${at}/${name}`, oldMap[name], newMap[name], out);
  }
}

/** `dependentSchemas`: a new entry narrows, a dropped one relaxes, a changed one recurses. */
function diffDependentSchemas(at: string, ov: unknown, nv: unknown, out: DiffEntry[], ctx: Ctx): void {
  const oldMap = isObject(ov) ? ov : {};
  const newMap = isObject(nv) ? nv : {};
  for (const name of new Set([...Object.keys(oldMap), ...Object.keys(newMap)])) {
    const inOld = name in oldMap;
    const inNew = name in newMap;
    if (inOld && inNew) { walk(`${at}/${name}`, oldMap[name], newMap[name], out, ctx); continue; }
    out.push({
      path: `${at}/${name}`,
      kind: inNew ? 'breaking' : 'non-breaking',
      change: inNew ? 'dependent schema added' : 'dependent schema removed',
      oldValue: oldMap[name], newValue: newMap[name],
    });
  }
}

/** Draft-07 `dependencies`: each entry is a `dependentRequired` array or a `dependentSchemas` schema. */
function diffDependencies(at: string, ov: unknown, nv: unknown, out: DiffEntry[], ctx: Ctx): void {
  const oldMap = isObject(ov) ? ov : {};
  const newMap = isObject(nv) ? nv : {};
  for (const name of new Set([...Object.keys(oldMap), ...Object.keys(newMap)])) {
    const o = oldMap[name];
    const n = newMap[name];
    if (deepEqual(o, n)) { continue; }
    if ((o === undefined || Array.isArray(o)) && (n === undefined || Array.isArray(n))) {
      diffRequired(`${at}/${name}`, o, n, out);
    } else if (o !== undefined && n !== undefined && !Array.isArray(o) && !Array.isArray(n)) {
      walk(`${at}/${name}`, o, n, out, ctx);
    } else if (o === undefined || n === undefined) {
      out.push({
        path: `${at}/${name}`, kind: n !== undefined ? 'breaking' : 'non-breaking',
        change: n !== undefined ? 'dependency added' : 'dependency removed', oldValue: o, newValue: n,
      });
    } else {
      out.push({ path: `${at}/${name}`, kind: 'unclassified', change: 'dependency form changed', oldValue: o, newValue: n });
    }
  }
}

function diffSchemaMap(
  at: string, key: string, closedNew: boolean, ov: unknown, nv: unknown, out: DiffEntry[], ctx: Ctx,
): void {
  const oldMap = isObject(ov) ? ov : {};
  const newMap = isObject(nv) ? nv : {};
  const names = new Set([...Object.keys(oldMap), ...Object.keys(newMap)]);
  const isDefs = key === '$defs' || key === 'definitions';
  for (const name of names) {
    const inOld = name in oldMap;
    const inNew = name in newMap;
    if (isDefs && inOld !== inNew) {
      // F15-FR-12 — a definition is reached through references, which are
      // compared through their targets; its mere presence validates nothing.
      // Removing one the new schema still references leaves that reference
      // dangling, which is breaking.
      const dangling = !inNew && (ctx.newRefs ??= collectRefs(ctx.newRoot, new Set())).has(refTo(`${at}/${name}`));
      out.push({
        path: `${at}/${name}`,
        kind: dangling ? 'breaking' : 'informational',
        change: inNew ? 'definition added' : dangling ? 'definition removed but still referenced' : 'definition removed',
        oldValue: oldMap[name], newValue: newMap[name],
      });
      continue;
    }
    if (key === 'patternProperties' && !inOld && inNew) {
      // F15-FR-13 — a new pattern constrains every matching name, including
      // names an open object already accepted, so it is not provably safe.
      out.push({ path: `${at}/${name}`, kind: 'unclassified', change: 'pattern property added', newValue: newMap[name] });
      continue;
    }
    if (inOld && !inNew) {
      out.push({
        path: `${at}/${name}`,
        kind: closedNew && !isDefs ? 'breaking' : 'non-breaking',
        change: closedNew ? 'property removed (additionalProperties is false)' : 'property definition removed',
        oldValue: oldMap[name],
      });
    } else if (!inOld && inNew) {
      out.push({ path: `${at}/${name}`, kind: 'non-breaking', change: 'property added', newValue: newMap[name] });
    } else {
      walk(`${at}/${name}`, oldMap[name], newMap[name], out, ctx);
    }
  }
}

// ── Report rendering (Markdown) ──────────────────────────────────────────────

const ORDER: DiffKind[] = ['breaking', 'non-breaking', 'informational', 'unclassified'];
const LABEL: Record<DiffKind, string> = {
  breaking: 'Breaking', 'non-breaking': 'Non-breaking',
  informational: 'Informational', unclassified: 'Unclassified',
};

/** Count entries by kind. */
export function summarise(entries: DiffEntry[]): Record<DiffKind, number> {
  const counts: Record<DiffKind, number> = { breaking: 0, 'non-breaking': 0, informational: 0, unclassified: 0 };
  for (const e of entries) { counts[e.kind]++; }
  return counts;
}

/** One-line summary (F15-FR-10). */
export function summaryLine(entries: DiffEntry[]): string {
  const c = summarise(entries);
  return ORDER.map(k => `${c[k]} ${LABEL[k].toLowerCase()}`).join(', ');
}

/** Grouped, text-first Markdown report (F15-FR-09); severity by label, not colour. */
export function renderReport(entries: DiffEntry[], header: string): string {
  const lines: string[] = [`# Schema diff — ${header}`, '', `**Summary:** ${summaryLine(entries)}`, ''];
  for (const kind of ORDER) {
    const group = entries.filter(e => e.kind === kind);
    if (!group.length) { continue; }
    lines.push(`## ${LABEL[kind]} (${group.length})`, '');
    for (const e of group) {
      const oldStr = e.oldValue === undefined ? '—' : JSON.stringify(e.oldValue);
      const newStr = e.newValue === undefined ? '—' : JSON.stringify(e.newValue);
      lines.push(`- \`${e.path || '(root)'}\` — ${e.change}: ${oldStr} → ${newStr}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
