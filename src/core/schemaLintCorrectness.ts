// F17-FR-17..20 — correctness rules: schemas that pass their meta-schema and
// still cannot be what the author meant. Pure functions over the linter's
// normalised tree (F17-NFR-02); no file or network access of their own — the
// one file check (`no-unresolved-ref` on a relative file `$ref`) goes through
// a predicate the caller supplies.

import type { LintFinding, TreeNode } from './schemaLinter';
import { rankEnumCandidates } from './validationFix';

type ObjectNode = Extract<TreeNode, { kind: 'object' }>;

/** Options a caller can pass to the correctness rules. */
export interface CorrectnessOptions {
  /**
   * True when a relative file reference (the `$ref` with its fragment removed,
   * exactly as written) names an existing file, resolved against the schema
   * file's own directory. Absent: file references are not checked.
   */
  fileExists?: (relativeRef: string) => boolean;
}

/** Where a node sits, as far as the correctness rules care. */
export interface NodeContext {
  /** The innermost enclosing schema resource (the root, or a node with its own `$id`). */
  resource: ObjectNode;
  /** True when that resource's base is an absolute non-file URI, so relative refs are remote. */
  remoteBase: boolean;
  /** True for a subschema in an applicator position, whose parent may declare its names. */
  inApplicator: boolean;
}

/** Document-wide facts the reference rule needs, gathered once per run. */
export interface DocumentIndex {
  /** Every `$anchor` / `$dynamicAnchor` / fragment-only `$id` name in the document. */
  anchors: Set<string>;
  /** Every `$id` / `id` string in the document (embedded resources a ref may name). */
  ids: Set<string>;
}

function prop(node: ObjectNode, key: string) {
  return node.props.find(p => p.key === key);
}

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** Collect anchors and ids across the whole document (conservative: any match anywhere counts). */
export function indexDocument(root: TreeNode): DocumentIndex {
  const index: DocumentIndex = { anchors: new Set(), ids: new Set() };
  const visit = (node: TreeNode): void => {
    if (node.kind === 'array') { node.items.forEach(visit); return; }
    if (node.kind !== 'object') { return; }
    for (const p of node.props) {
      if (p.value.kind === 'scalar' && typeof p.value.value === 'string') {
        if (p.key === '$anchor' || p.key === '$dynamicAnchor') { index.anchors.add(p.value.value); }
        if (p.key === '$id' || p.key === 'id') {
          index.ids.add(p.value.value);
          if (p.value.value.startsWith('#')) { index.anchors.add(p.value.value.slice(1)); }
        }
      }
      visit(p.value);
    }
  };
  visit(root);
  return index;
}

/** The context of a child resource: a node declaring a non-fragment `$id` starts a new one. */
export function enterResource(node: ObjectNode, parent: NodeContext): NodeContext {
  const id = prop(node, '$id') ?? prop(node, 'id');
  if (!id || id.value.kind !== 'scalar' || typeof id.value.value !== 'string' || id.value.value.startsWith('#')) {
    return parent;
  }
  const value = id.value.value;
  const remoteBase = SCHEME.test(value) ? !/^file:/i.test(value) : parent.remoteBase;
  return { ...parent, resource: node, remoteBase };
}

function decodeSegment(segment: string): string {
  let decoded = segment;
  try { decoded = decodeURIComponent(segment); } catch { /* keep as written */ }
  return decoded.replace(/~1/g, '/').replace(/~0/g, '~');
}

function resolvePointer(root: TreeNode, pointer: string): boolean {
  if (pointer === '') { return true; }
  if (!pointer.startsWith('/')) { return false; }
  let current: TreeNode | undefined = root;
  for (const raw of pointer.slice(1).split('/')) {
    const segment = decodeSegment(raw);
    if (!current) { return false; }
    if (current.kind === 'object') { current = current.props.find(p => p.key === segment)?.value; }
    else if (current.kind === 'array') { current = /^(0|[1-9]\d*)$/.test(segment) ? current.items[Number(segment)] : undefined; }
    else { return false; }
  }
  return current !== undefined;
}

/**
 * F17-FR-17 — a local `$ref` with no target, or a relative file `$ref` whose
 * file does not exist. Remote references are never fetched; a reference that
 * may name an embedded resource (`$id`) is given the benefit of the doubt.
 */
export function checkUnresolvedRef(
  node: ObjectNode,
  context: NodeContext,
  index: DocumentIndex,
  options: CorrectnessOptions,
  findings: LintFinding[],
): void {
  const ref = prop(node, '$ref');
  if (!ref || ref.value.kind !== 'scalar' || typeof ref.value.value !== 'string') { return; }
  const value = ref.value.value;
  const hash = value.indexOf('#');
  const target = hash < 0 ? value : value.slice(0, hash);
  const fragment = hash < 0 ? undefined : value.slice(hash + 1);
  const report = (message: string): void => {
    findings.push({
      ruleId: 'no-unresolved-ref', message,
      offset: ref.value.offset, length: ref.value.length, defaultSeverity: 'warning',
    });
  };

  if (target === '') {
    if (fragment === undefined || fragment === '') { return; }
    if (fragment.startsWith('/') || fragment === '') {
      if (!resolvePointer(context.resource, fragment)) {
        report(`"$ref" points at "#${fragment}", which does not exist in this schema.`);
      }
      return;
    }
    let name = fragment;
    try { name = decodeURIComponent(fragment); } catch { /* keep */ }
    if (!index.anchors.has(name)) {
      report(`"$ref" points at the anchor "#${name}", which no "$anchor" in this schema declares.`);
    }
    return;
  }

  // A file reference: only a plain relative path against a local base is checked.
  if (!options.fileExists || context.remoteBase || SCHEME.test(target) || target.startsWith('//')) { return; }
  if (index.ids.has(target) || index.ids.has(value)) { return; }
  let relative = target;
  try { relative = decodeURIComponent(target); } catch { /* keep */ }
  if (!options.fileExists(relative)) {
    report(`"$ref" names the file "${relative}", which does not exist.`);
  }
}

const COMBINED = ['allOf', 'anyOf', 'oneOf', '$ref', 'if', '$dynamicRef', '$recursiveRef'];

/**
 * F17-FR-18 — a `required` name no `properties` entry declares and no
 * `patternProperties` pattern matches. An error when `additionalProperties` is
 * `false` (no document can be valid), a warning otherwise, with a rename fix
 * to a near-miss declared name. Silent where another subschema may declare the
 * name: a combined node, a subschema in an applicator position, or a node that
 * declares no properties of its own. Returns the offsets it reported, so the
 * older `no-empty-required` rule does not report the same name twice.
 */
export function checkRequiredDeclared(node: ObjectNode, context: NodeContext, findings: LintFinding[]): Set<number> {
  const reported = new Set<number>();
  const required = prop(node, 'required');
  if (!required || required.value.kind !== 'array' || context.inApplicator) { return reported; }
  if (COMBINED.some(key => prop(node, key))) { return reported; }
  const properties = prop(node, 'properties');
  const patternProperties = prop(node, 'patternProperties');
  const additional = prop(node, 'additionalProperties');
  if (!properties && !patternProperties && !additional) { return reported; }

  const declared = properties?.value.kind === 'object' ? properties.value.props.map(p => p.key) : [];
  const patterns: RegExp[] = [];
  if (patternProperties?.value.kind === 'object') {
    for (const p of patternProperties.value.props) {
      try { patterns.push(new RegExp(p.key, 'u')); } catch { return reported; }
    }
  }
  const closed = additional?.value.kind === 'scalar' && additional.value.value === false;

  for (const item of required.value.items) {
    if (item.kind !== 'scalar' || typeof item.value !== 'string') { continue; }
    const name = item.value;
    if (declared.includes(name) || patterns.some(re => re.test(name))) { continue; }
    const [closest] = rankEnumCandidates(name, declared.filter(d => !requiredNames(required.value).includes(d)));
    const suggestion = closest?.preferred ? (closest.value as string) : undefined;
    findings.push({
      ruleId: 'required-declared',
      message: `Required property "${name}" is not declared in "properties"`
        + (closed ? ' and "additionalProperties" is false, so no document can be valid.' : '.')
        + (suggestion ? ` Did you mean "${suggestion}"?` : ''),
      offset: item.offset, length: item.length,
      defaultSeverity: closed ? 'error' : 'warning',
      fix: suggestion
        ? { kind: 'replaceRange', title: `Rename to "${suggestion}"`, offset: item.offset, length: item.length, text: JSON.stringify(suggestion) }
        : undefined,
    });
    reported.add(item.offset);
  }
  return reported;
}

function requiredNames(node: TreeNode): string[] {
  return node.kind === 'array'
    ? node.items.flatMap(i => (i.kind === 'scalar' && typeof i.value === 'string' ? [i.value] : []))
    : [];
}

const APPLIES_TO: Record<string, readonly string[]> = {
  number: ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf'],
  string: ['minLength', 'maxLength', 'pattern'],
  array: ['items', 'prefixItems', 'additionalItems', 'contains', 'minContains', 'maxContains',
    'minItems', 'maxItems', 'uniqueItems', 'unevaluatedItems'],
  object: ['properties', 'patternProperties', 'additionalProperties', 'required', 'minProperties',
    'maxProperties', 'dependentRequired', 'dependentSchemas', 'propertyNames',
    'unevaluatedProperties', 'dependencies'],
};
const KEYWORD_TYPE = new Map<string, string>(
  Object.entries(APPLIES_TO).flatMap(([type, keywords]) => keywords.map(k => [k, type] as [string, string])),
);
const INSTANCE_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'null', 'array', 'object']);

/** The instance types a node's `type` allows, or undefined when it has none (or one we do not know). */
function allowedTypes(node: ObjectNode): string[] | undefined {
  const type = prop(node, 'type');
  if (!type) { return undefined; }
  const names = type.value.kind === 'scalar' ? [type.value.value]
    : type.value.kind === 'array' ? type.value.items.map(i => (i.kind === 'scalar' ? i.value : undefined))
    : [undefined];
  if (!names.length || names.some(n => typeof n !== 'string' || !INSTANCE_TYPES.has(n))) { return undefined; }
  return names as string[];
}

function describeTypes(types: string[]): string {
  return types.length === 1 ? `"${types[0]}"` : `any of ${types.map(t => `"${t}"`).join(', ')}`;
}

/**
 * F17-FR-19 — a keyword that applies to none of the instance types `type`
 * allows (`minimum` beside `"type": "string"`), which validation silently
 * ignores. A node without `type` is never reported.
 */
export function checkKeywordAppliesToType(node: ObjectNode, findings: LintFinding[]): void {
  const types = allowedTypes(node);
  if (!types) { return; }
  const effective = new Set(types.map(t => (t === 'integer' ? 'number' : t)));
  for (const entry of node.props) {
    const appliesTo = KEYWORD_TYPE.get(entry.key);
    if (!appliesTo || effective.has(appliesTo)) { continue; }
    findings.push({
      ruleId: 'keyword-applies-to-type',
      message: `"${entry.key}" applies only to ${appliesTo === 'number' ? 'numbers' : `${appliesTo}s`}, and "type" allows ${describeTypes(types)}, so it has no effect.`,
      offset: entry.keyOffset, length: entry.keyLength, defaultSeverity: 'warning',
    });
  }
}

function numberAt(node: ObjectNode, key: string): { value: number; at: TreeNode } | undefined {
  const entry = prop(node, key);
  return entry && entry.value.kind === 'scalar' && typeof entry.value.value === 'number'
    ? { value: entry.value.value, at: entry.value }
    : undefined;
}

function contradiction(at: TreeNode, message: string): LintFinding {
  return { ruleId: 'no-contradiction', message, offset: at.offset, length: at.length, defaultSeverity: 'warning' };
}

interface Bound { value: number; exclusive: boolean; at: TreeNode; key: string }

/** The tightest lower (or upper) numeric bound, across both draft-04 and later spellings. */
function numericBound(node: ObjectNode, side: 'min' | 'max'): Bound | undefined {
  const inclusiveKey = side === 'min' ? 'minimum' : 'maximum';
  const exclusiveKey = side === 'min' ? 'exclusiveMinimum' : 'exclusiveMaximum';
  const inclusive = numberAt(node, inclusiveKey);
  const exclusiveEntry = prop(node, exclusiveKey);
  const exclusiveFlag = exclusiveEntry?.value.kind === 'scalar' && exclusiveEntry.value.value === true;
  const exclusive = numberAt(node, exclusiveKey);
  const candidates: Bound[] = [];
  if (inclusive) { candidates.push({ value: inclusive.value, exclusive: exclusiveFlag, at: inclusive.at, key: inclusiveKey }); }
  if (exclusive) { candidates.push({ value: exclusive.value, exclusive: true, at: exclusive.at, key: exclusiveKey }); }
  const [first, ...rest] = candidates;
  if (!first) { return undefined; }
  const tighter = (a: Bound, b: Bound): Bound => {
    if (a.value !== b.value) { return (side === 'min' ? a.value > b.value : a.value < b.value) ? a : b; }
    return a.exclusive ? a : b;
  };
  return rest.reduce((best, next) => tighter(best, next), first);
}

const COUNT_PAIRS: Array<[string, string, string]> = [
  ['minLength', 'maxLength', 'string length'],
  ['minItems', 'maxItems', 'item count'],
  ['minProperties', 'maxProperties', 'property count'],
  ['minContains', 'maxContains', 'contains count'],
];

function jsonTypeOf(value: unknown): string[] {
  if (value === null) { return ['null']; }
  if (Array.isArray(value)) { return ['array']; }
  if (typeof value === 'number') { return Number.isInteger(value) ? ['number', 'integer'] : ['number']; }
  return [typeof value];
}

function plainOf(node: TreeNode): unknown {
  if (node.kind === 'scalar') { return node.value; }
  if (node.kind === 'array') { return node.items.map(plainOf); }
  return Object.fromEntries(node.props.map(p => [p.key, plainOf(p.value)]));
}

/**
 * F17-FR-20 — bounds that exclude every value, and an `enum` / `const` value
 * the sibling `type` rejects. Reported on the offending value.
 */
export function checkContradiction(node: ObjectNode, findings: LintFinding[]): void {
  const low = numericBound(node, 'min');
  const high = numericBound(node, 'max');
  if (low && high && (low.value > high.value || (low.value === high.value && (low.exclusive || high.exclusive)))) {
    findings.push(contradiction(low.at,
      `"${low.key}" ${low.value} and "${high.key}" ${high.value} exclude every number.`));
  }
  for (const [minKey, maxKey, what] of COUNT_PAIRS) {
    const min = numberAt(node, minKey);
    const max = numberAt(node, maxKey);
    if (min && max && min.value > max.value) {
      findings.push(contradiction(min.at, `"${minKey}" ${min.value} is above "${maxKey}" ${max.value}: no ${what} satisfies both.`));
    }
  }

  const types = allowedTypes(node);
  if (!types) { return; }
  const accepts = (value: unknown): boolean => jsonTypeOf(value).some(t => types.includes(t));
  const constant = prop(node, 'const');
  if (constant && !accepts(plainOf(constant.value))) {
    findings.push(contradiction(constant.value, `"const" is not ${describeTypes(types)}, so "type" rejects it and no value is valid.`));
  }
  const enumeration = prop(node, 'enum');
  if (enumeration?.value.kind === 'array') {
    for (const item of enumeration.value.items) {
      if (!accepts(plainOf(item))) {
        findings.push(contradiction(item, `This "enum" value is not ${describeTypes(types)}, so "type" rejects it.`));
      }
    }
  }
}
