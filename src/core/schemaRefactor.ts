// F30 — schema refactorings. Pure and VS Code-free: every operation is computed
// as a list of text edits against the *unmodified* source (F30-FR-01), so
// formatting and comments outside the edited span survive — a
// parse-and-reserialise approach would not. JSON/JSONC only (F30's Out of Scope).
//
// Every operation is total: it either returns edits or a refusal reason
// (F30-FR-02), and never throws on arbitrary input (F30-NFR-03).

import { parseTree, findNodeAtOffset, findNodeAtLocation, getNodePath, type Node } from 'jsonc-parser';
import { parseJsonPointer, type SourceSpan } from './schemaPointer';

export interface TextEditOp {
  offset: number;
  length: number;
  newText: string;
}

export type RefactorResult =
  | { ok: true; edits: TextEditOp[] }
  | { ok: false; reason: string };

const refuse = (reason: string): RefactorResult => ({ ok: false, reason });

/** The two spellings of the definitions container, newest first. */
const DEF_CONTAINERS = ['$defs', 'definitions'] as const;
type DefContainer = (typeof DEF_CONTAINERS)[number];

// ── Text utilities ───────────────────────────────────────────────────────────

/** Apply edits to `text`. Highest offset first, so earlier offsets stay valid. */
export function applyEdits(text: string, edits: TextEditOp[]): string {
  return [...edits]
    .sort((a, b) => b.offset - a.offset)
    .reduce((acc, e) => acc.slice(0, e.offset) + e.newText + acc.slice(e.offset + e.length), text);
}

/**
 * Detect the document's indentation unit (F30-FR-03) so inserted text matches
 * what is already there: a tab if any line is tab-indented, else the narrowest
 * non-zero space indent observed, else two spaces.
 */
export function detectIndent(text: string): string {
  let narrowest = Infinity;
  for (const line of text.split('\n')) {
    const lead = /^[ \t]+/.exec(line)?.[0];
    if (!lead || line.trim() === '') { continue; }
    if (lead.includes('\t')) { return '\t'; }
    narrowest = Math.min(narrowest, lead.length);
  }
  return narrowest === Infinity ? '  ' : ' '.repeat(narrowest);
}

/** Leading whitespace of the line `offset` sits on. */
function lineIndentAt(text: string, offset: number): string {
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  return /^[ \t]*/.exec(text.slice(lineStart, offset))?.[0] ?? '';
}

/**
 * Re-indent a multi-line source slice moved from `from` to `to` indentation.
 * The first line carries no indent (a node's text starts at its first token),
 * so only continuation lines shift.
 */
function reindent(source: string, from: string, to: string): string {
  if (from === to) { return source; }
  const [first, ...rest] = source.split('\n');
  return [
    first,
    ...rest.map(line => (line.startsWith(from) ? to + line.slice(from.length) : line)),
  ].join('\n');
}

// ── AST helpers ──────────────────────────────────────────────────────────────

function parse(text: string): Node | undefined {
  try {
    const root = parseTree(text);
    return root && root.type === 'object' ? root : undefined;
  } catch {
    return undefined;
  }
}

/** Property nodes of an object node, in source order. */
function properties(objectNode: Node): Node[] {
  return (objectNode.children ?? []).filter(c => c.type === 'property');
}

function propertyNamed(objectNode: Node, key: string): Node | undefined {
  return properties(objectNode).find(p => p.children?.[0]?.value === key);
}

function keyNodeOf(propertyNode: Node): Node | undefined { return propertyNode.children?.[0]; }
function valueNodeOf(propertyNode: Node): Node | undefined { return propertyNode.children?.[1]; }

function nodeText(text: string, node: Node): string {
  return text.slice(node.offset, node.offset + node.length);
}

interface Container { name: DefContainer; node: Node }

/** Every definitions container the document has — both spellings may coexist. */
function containersOf(root: Node): Container[] {
  const found: Container[] = [];
  for (const name of DEF_CONTAINERS) {
    const prop = propertyNamed(root, name);
    const value = prop && valueNodeOf(prop);
    if (value?.type === 'object') { found.push({ name, node: value }); }
  }
  return found;
}

/** The container holding definition `name` — the given spelling, else the first that has it. */
function containerFor(root: Node, name: string, preferred?: DefContainer): Container | undefined {
  const all = containersOf(root);
  return all.find(c => c.name === preferred && propertyNamed(c.node, name))
    ?? all.find(c => propertyNamed(c.node, name));
}

/** The draft a root `$schema` declares predates `$defs` (draft-04/06/07). */
function declaresPre2019(root: Node): boolean {
  const schema = propertyNamed(root, '$schema');
  const value = schema && valueNodeOf(schema);
  return typeof value?.value === 'string' && /draft-0[0-7]\b/.test(value.value);
}

/** RFC 6901 escape for one pointer segment. */
function escapeSegment(segment: string): string {
  return segment.replace(/~/g, '~0').replace(/\//g, '~1');
}

/**
 * One pointer segment as it appears in a `$ref` URI fragment: RFC 6901-escaped,
 * then percent-encoded where a URI forbids the character (space, `%`, `"`, …).
 * Other non-ASCII characters stay as typed, as IRIs allow.
 */
export function encodeRefSegment(segment: string): string {
  return escapeSegment(segment).replace(/[\u0000-\u0020"#%<>[\\\]^`{|}\u007f]/g,
    c => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
}

/** Walk every string node that is the value of a `$ref` property. */
function forEachRef(root: Node, visit: (ref: string, node: Node, path: (string | number)[]) => void): void {
  const walk = (node: Node): void => {
    if (node.type === 'object') {
      for (const prop of properties(node)) {
        const key = keyNodeOf(prop);
        const value = valueNodeOf(prop);
        if (!value) { continue; }
        if (key?.value === '$ref' && value.type === 'string' && typeof value.value === 'string') {
          visit(value.value, value, getNodePath(value));
        }
        walk(value);
      }
      return;
    }
    if (node.type === 'array') { (node.children ?? []).forEach(walk); }
  };
  walk(root);
  return;
}

/** Local (`#/…`) pointer segments of a ref, or undefined when it is not local. */
function localSegments(ref: string): string[] | undefined {
  if (ref !== '#' && !ref.startsWith('#/')) { return undefined; }
  return parseJsonPointer(ref);
}

/**
 * Pointer segments of a ref into this document: a local `#/…` ref, or one that
 * names the document through its own root `$id` (`https://x/s.json#/$defs/A`,
 * or `s.json#/$defs/A` relative to it).
 */
function selfSegments(ref: string, rootId: string | undefined): string[] | undefined {
  const local = localSegments(ref);
  if (local || !rootId) { return local; }
  const hash = ref.indexOf('#');
  if (hash <= 0) { return undefined; }
  const uri = ref.slice(0, hash);
  const id = rootId.replace(/#$/, '');
  if (uri !== id && !id.endsWith(`/${uri}`)) { return undefined; }
  return localSegments(ref.slice(hash));
}

function rootIdOf(root: Node): string | undefined {
  const id = propertyNamed(root, '$id');
  const value = id && valueNodeOf(id);
  return typeof value?.value === 'string' ? value.value : undefined;
}

// ── Schema positions ─────────────────────────────────────────────────────────

/** Keywords whose value is a map of name → schema. */
const SCHEMA_MAPS = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas', 'dependencies']);
/** Keywords whose value is one schema. */
const SCHEMA_SINGLES = new Set([
  'additionalProperties', 'not', 'if', 'then', 'else', 'contains', 'propertyNames',
  'unevaluatedItems', 'unevaluatedProperties', 'additionalItems', 'contentSchema',
]);
/** Keywords whose value is a list of schemas. */
const SCHEMA_LISTS = new Set(['allOf', 'anyOf', 'oneOf', 'prefixItems']);

/**
 * Whether `path` (from the document root) addresses a schema — as opposed to a
 * `properties` map itself, or data inside `default`, `examples`, `const` or
 * `enum`, which only look like objects.
 */
export function isSchemaPath(path: (string | number)[]): boolean {
  let state: 'schema' | 'map' | 'list' | 'items' = 'schema';
  for (const segment of path) {
    if (state === 'map') { state = 'schema'; continue; }
    if (state === 'list' || state === 'items') {
      if (typeof segment === 'number') { state = 'schema'; continue; }
      if (state === 'list') { return false; }
      // A single (pre-2020) `items` schema: this segment is a keyword inside
      // it, classified below like any other.
    }
    const key = String(segment);
    if (SCHEMA_MAPS.has(key)) { state = 'map'; }
    else if (SCHEMA_SINGLES.has(key)) { state = 'schema'; }
    else if (SCHEMA_LISTS.has(key)) { state = 'list'; }
    else if (key === 'items') { state = 'items'; }
    else { return false; }
  }
  return state === 'schema' || state === 'items';
}

// ── Extract to $defs (F30-FR-04/05) ──────────────────────────────────────────

/**
 * Move the object subschema containing `offset` into the root definitions
 * container under `name`, replacing it in place with a `$ref`.
 */
export function extractDefinition(text: string, offset: number, name: string): RefactorResult {
  const root = parse(text);
  if (!root) { return refuse('The document is not a JSON object.'); }
  if (!name.trim()) { return refuse('A definition name is required.'); }

  const target = enclosingSchema(findNodeAtOffset(root, offset));
  if (!target) { return refuse('Place the cursor inside an object subschema to extract it.'); }
  if (target === root) { return refuse('The root schema cannot be extracted into its own $defs.'); }

  const path = getNodePath(target);
  if (DEF_CONTAINERS.includes(path[0] as DefContainer) && path.length === 2) {
    return refuse('This is already a definition.');
  }
  const props = properties(target);
  if (props.length === 1 && keyNodeOf(props[0])?.value === '$ref') {
    return refuse('This subschema is already a $ref.');
  }

  // The container to extend: the only one present, else the draft's spelling.
  const present = containersOf(root);
  const spelling: DefContainer = declaresPre2019(root) ? 'definitions' : '$defs';
  const container = present.length > 1 ? present.find(c => c.name === spelling) : present[0];
  const containerName: DefContainer = container?.name ?? spelling;
  if (container && propertyNamed(container.node, name)) {
    return refuse(`"${name}" is already defined in ${containerName}.`);
  }

  const unit = detectIndent(text);
  const bodyIndent = lineIndentAt(text, target.offset);
  const body = nodeText(text, target);

  const edits: TextEditOp[] = [{
    offset: target.offset,
    length: target.length,
    newText: `{ "$ref": ${JSON.stringify(`#/${containerName}/${encodeRefSegment(name)}`)} }`,
  }];

  if (container) {
    const entryIndent = lineIndentAt(text, container.node.offset) + unit;
    const entry = `${JSON.stringify(name)}: ${reindent(body, bodyIndent, entryIndent)}`;
    const existing = properties(container.node);
    edits.push(
      existing.length
        ? { offset: container.node.offset + 1, length: 0, newText: `\n${entryIndent}${entry},` }
        : {
          offset: container.node.offset,
          length: container.node.length,
          newText: `{\n${entryIndent}${entry}\n${lineIndentAt(text, container.node.offset)}}`,
        },
    );
  } else {
    const rootIndent = lineIndentAt(text, root.offset);
    const entryIndent = rootIndent + unit + unit;
    const entry = `${JSON.stringify(name)}: ${reindent(body, bodyIndent, entryIndent)}`;
    const block = `${JSON.stringify(containerName)}: {\n${entryIndent}${entry}\n${rootIndent}${unit}}`;
    const rootProps = properties(root);
    edits.push(
      rootProps.length
        ? {
          offset: rootProps[rootProps.length - 1].offset + rootProps[rootProps.length - 1].length,
          length: 0,
          newText: `,\n${rootIndent}${unit}${block}`,
        }
        : { offset: root.offset, length: root.length, newText: `{\n${rootIndent}${unit}${block}\n${rootIndent}}` },
    );
  }

  return { ok: true, edits };
}

/**
 * The subschema the cursor is in: on a property name in a `properties` map,
 * that property's schema; otherwise the nearest enclosing object that is a
 * schema — never a `properties` map itself, nor data inside `default`,
 * `examples`, `const` or `enum`, which only look like objects.
 */
function enclosingSchema(node: Node | undefined): Node | undefined {
  const property = node?.parent?.type === 'property' && node.parent.children?.[0] === node ? node.parent : undefined;
  const value = property && valueNodeOf(property);
  if (value?.type === 'object' && isSchemaPath(getNodePath(value))) { return value; }
  let cur = enclosingObject(node);
  while (cur && !isSchemaPath(getNodePath(cur))) { cur = enclosingObject(cur.parent); }
  return cur;
}

function enclosingObject(node: Node | undefined): Node | undefined {
  let cur = node;
  while (cur && cur.type !== 'object') { cur = cur.parent; }
  return cur;
}

// ── Inline a $ref (F30-FR-06/07/08) ──────────────────────────────────────────

/** Replace the `$ref` object containing `offset` with its target's source text. */
export function inlineRef(text: string, offset: number): RefactorResult {
  const root = parse(text);
  if (!root) { return refuse('The document is not a JSON object.'); }

  const holder = enclosingObject(findNodeAtOffset(root, offset));
  if (!holder) { return refuse('Place the cursor on a $ref to inline it.'); }
  const refProp = propertyNamed(holder, '$ref');
  const refValue = refProp && valueNodeOf(refProp);
  if (!refValue || refValue.type !== 'string' || typeof refValue.value !== 'string') {
    return refuse('Place the cursor on a $ref to inline it.');
  }
  if (properties(holder).length > 1) {
    // Merging $ref with siblings is draft-dependent; refuse rather than guess.
    return refuse('This $ref has sibling keywords, which cannot be merged safely.');
  }

  const ref = refValue.value;
  const segments = localSegments(ref);
  if (!segments) { return refuse('Only local (#/…) references can be inlined; use Bundle for external ones.'); }
  if (!segments.length) { return refuse('The root schema cannot be inlined into itself.'); }

  const target = findNodeAtLocation(root, segments);
  if (!target) { return refuse(`"${ref}" does not resolve in this document.`); }
  if (isRecursive(root, segments)) {
    return refuse('This reference is recursive and cannot be inlined.');
  }

  const body = reindent(
    nodeText(text, target),
    lineIndentAt(text, target.offset),
    lineIndentAt(text, holder.offset),
  );
  return { ok: true, edits: [{ offset: holder.offset, length: holder.length, newText: body }] };
}

/** True when `#/segments` transitively references itself. */
function isRecursive(root: Node, segments: string[]): boolean {
  // Keyed by the segment list itself: joining with '/' would confuse a key
  // that contains a slash with two levels.
  const startKey = JSON.stringify(segments);
  const seen = new Set<string>();
  const queue = [startKey];
  while (queue.length) {
    const key = queue.shift() as string;
    const node = findNodeAtLocation(root, JSON.parse(key) as string[]);
    if (!node) { continue; }
    let hitsStart = false;
    forEachRef(node, ref => {
      const segs = localSegments(ref);
      if (!segs) { return; }
      const targetKey = JSON.stringify(segs);
      if (targetKey === startKey) { hitsStart = true; return; }
      if (!seen.has(targetKey)) { seen.add(targetKey); queue.push(targetKey); }
    });
    if (hitsStart) { return true; }
  }
  return false;
}

// ── Find references & rename (F30-FR-09/10) ──────────────────────────────────

export interface DefinitionReference {
  /** Span of the `$ref` string token, quotes included. */
  span: SourceSpan;
  /** The full reference text. */
  ref: string;
}

/**
 * Every local `$ref` targeting definition `name`, including refs that point
 * *into* it (`#/$defs/Address/properties/street`). Pointer comparison is
 * RFC 6901-correct, so an escaped segment matches its unescaped key.
 */
export function findDefinitionReferences(text: string, name: string, spelling?: DefContainer): DefinitionReference[] {
  const root = parse(text);
  if (!root) { return []; }
  const container = containerFor(root, name, spelling);
  if (!container) { return []; }
  const rootId = rootIdOf(root);
  const hits: DefinitionReference[] = [];
  forEachRef(root, (ref, node) => {
    const segs = selfSegments(ref, rootId);
    if (!segs || segs.length < 2) { return; }
    if (segs[0] !== container.name || segs[1] !== name) { return; }
    hits.push({ span: { start: node.offset, end: node.offset + node.length }, ref });
  });
  return hits;
}

/** Rename a definition and rewrite every reference to it. */
export function renameDefinition(
  text: string, oldName: string, newName: string, spelling?: DefContainer,
): RefactorResult {
  const root = parse(text);
  if (!root) { return refuse('The document is not a JSON object.'); }
  if (!newName.trim()) { return refuse('A new name is required.'); }
  if (!containersOf(root).length) { return refuse('This document has no $defs/definitions block.'); }
  const container = containerFor(root, oldName, spelling);
  const definition = container && propertyNamed(container.node, oldName);
  const keyNode = definition && keyNodeOf(definition);
  if (!container || !keyNode) { return refuse(`"${oldName}" is not defined in ${spelling ?? '$defs or definitions'}.`); }
  if (newName === oldName) { return refuse('The new name is the same as the old one.'); }
  if (propertyNamed(container.node, newName)) { return refuse(`"${newName}" is already defined.`); }

  const edits: TextEditOp[] = [
    { offset: keyNode.offset, length: keyNode.length, newText: JSON.stringify(newName) },
  ];
  for (const hit of findDefinitionReferences(text, oldName, container.name)) {
    edits.push({
      offset: hit.span.start,
      length: hit.span.end - hit.span.start,
      newText: JSON.stringify(withDefinitionName(hit.ref, newName)),
    });
  }
  return { ok: true, edits };
}

/**
 * `ref` pointing at definition `name` instead, everything else kept as written:
 * the URI before `#`, the container segment, and the raw (still encoded)
 * segments after the definition's name. The old name is not assumed to be
 * spelled any particular way — `My%20Type` and `My Type` both work.
 */
function withDefinitionName(ref: string, name: string): string {
  const hash = ref.indexOf('#');
  const raw = ref.slice(hash + 1).split('/');
  // raw = ['', container, oldName, ...rest]
  raw[2] = encodeRefSegment(name);
  return `${ref.slice(0, hash + 1)}${raw.join('/')}`;
}

// ── Unused definitions (F30-FR-11/12) ────────────────────────────────────────

export interface UnusedDefinition {
  name: string;
  /** Which container it lives in. */
  container: DefContainer;
  /** Span of the definition's key token, for a diagnostic. */
  span: SourceSpan;
}

/** Root keywords that describe a document rather than constrain instances. */
const NON_SCHEMA_ROOT_KEYS = new Set([
  '$schema', '$id', '$comment', '$vocabulary', '$anchor', 'title', 'description', 'examples', ...DEF_CONTAINERS,
]);

/** Every reference string in a subtree: `$ref`, `$dynamicRef` and `$recursiveRef`. */
function refsIn(node: Node): string[] {
  const refs: string[] = [];
  const walk = (n: Node): void => {
    if (n.type === 'array') { (n.children ?? []).forEach(walk); return; }
    if (n.type !== 'object') { return; }
    for (const prop of properties(n)) {
      const key = keyNodeOf(prop)?.value;
      const value = valueNodeOf(prop);
      if (!value) { continue; }
      if ((key === '$ref' || key === '$dynamicRef' || key === '$recursiveRef') && typeof value.value === 'string') {
        refs.push(value.value);
      }
      walk(value);
    }
  };
  walk(node);
  return refs;
}

/** A string-valued keyword of an object node, e.g. a definition's `$anchor`. */
function stringKeyword(node: Node | undefined, keyword: string): string | undefined {
  const prop = node?.type === 'object' ? propertyNamed(node, keyword) : undefined;
  const value = prop && valueNodeOf(prop);
  return typeof value?.value === 'string' ? value.value : undefined;
}

/**
 * Definitions nothing in this file reaches (F30-FR-11). Reachability is
 * transitive — a definition referenced only from another unreachable one is
 * itself unused — and counts every way a reference can name a definition: a
 * `#/$defs/…` pointer (percent-encoded or not), the document's own `$id` with
 * a pointer, the definition's `$anchor`/`$dynamicAnchor`, or its own `$id`.
 * A file with nothing at its root but definitions is a library whose
 * definitions are its exports, used from other files: nothing is reported.
 */
export function unusedDefinitions(text: string): UnusedDefinition[] {
  const root = parse(text);
  if (!root) { return []; }
  const containers = containersOf(root);
  if (!containers.length) { return []; }
  if (properties(root).every(p => NON_SCHEMA_ROOT_KEYS.has(keyNodeOf(p)?.value as string))) { return []; }

  interface Def { name: string; container: DefContainer; prop: Node; value: Node | undefined }
  const defs: Def[] = [];
  for (const container of containers) {
    for (const prop of properties(container.node)) {
      const key = keyNodeOf(prop);
      if (key && typeof key.value === 'string') {
        defs.push({ name: key.value, container: container.name, prop, value: valueNodeOf(prop) });
      }
    }
  }
  if (!defs.length) { return []; }

  const rootId = rootIdOf(root);
  /** The definitions a reference string can name. */
  const targetsOf = (ref: string): Def[] => {
    const segs = selfSegments(ref, rootId);
    if (segs) {
      return segs.length >= 2 ? defs.filter(d => d.container === segs[0] && d.name === segs[1]) : [];
    }
    const hash = ref.indexOf('#');
    const fragment = hash === -1 ? '' : ref.slice(hash + 1);
    const uri = hash === -1 ? ref : ref.slice(0, hash);
    return defs.filter(d => {
      const anchors = [stringKeyword(d.value, '$anchor'), stringKeyword(d.value, '$dynamicAnchor')];
      if (fragment && anchors.includes(fragment)) { return true; }
      const id = stringKeyword(d.value, '$id');
      return !!uri && !!id && (id === uri || id.endsWith(`/${uri}`) || uri.endsWith(`/${id}`));
    });
  };

  const reachable = new Set<Def>();
  const queue: Def[] = [];
  for (const prop of properties(root)) {
    if (DEF_CONTAINERS.includes(keyNodeOf(prop)?.value as DefContainer)) { continue; }
    const value = valueNodeOf(prop);
    if (value) { for (const ref of refsIn(value)) { queue.push(...targetsOf(ref)); } }
  }
  while (queue.length) {
    const def = queue.shift() as Def;
    if (reachable.has(def)) { continue; }
    reachable.add(def);
    if (def.value) { for (const ref of refsIn(def.value)) { queue.push(...targetsOf(ref)); } }
  }

  return defs.filter(d => !reachable.has(d)).map(d => {
    const key = keyNodeOf(d.prop) as Node;
    return { name: d.name, container: d.container, span: { start: key.offset, end: key.offset + key.length } };
  });
}

/** Delete every unused definition, leaving a document that still parses. */
export function removeUnusedDefinitions(text: string): RefactorResult {
  const root = parse(text);
  if (!root) { return refuse('The document is not a JSON object.'); }
  const containers = containersOf(root);
  if (!containers.length) { return refuse('This document has no $defs/definitions block.'); }
  const unused = unusedDefinitions(text);
  if (!unused.length) { return refuse('Every definition is referenced.'); }

  const edits: TextEditOp[] = [];
  for (const container of containers) {
    const unusedNames = new Set(unused.filter(u => u.container === container.name).map(u => u.name));
    if (!unusedNames.size) { continue; }
    const props = properties(container.node);
    const removeIdx = props
      .map((p, i) => ({ i, name: keyNodeOf(p)?.value as string }))
      .filter(({ name }) => unusedNames.has(name))
      .map(({ i }) => i);

    // All gone: empty the container rather than leave dangling separators.
    if (removeIdx.length === props.length) {
      edits.push({ offset: container.node.offset, length: container.node.length, newText: '{}' });
      continue;
    }
    for (const [start, end] of consecutiveRuns(removeIdx)) {
      const first = props[start];
      const last = props[end];
      if (end < props.length - 1) {
        // Eat the separator that follows the run.
        edits.push({ offset: first.offset, length: props[end + 1].offset - first.offset, newText: '' });
      } else {
        // Trailing run: eat the separator that precedes it (start > 0 here,
        // since not every property is being removed).
        const prevEnd = props[start - 1].offset + props[start - 1].length;
        edits.push({ offset: prevEnd, length: last.offset + last.length - prevEnd, newText: '' });
      }
    }
  }
  return { ok: true, edits };
}

/** Group a sorted index list into maximal consecutive [start, end] runs. */
function consecutiveRuns(indices: number[]): Array<[number, number]> {
  const runs: Array<[number, number]> = [];
  for (const i of indices) {
    const last = runs[runs.length - 1];
    if (last && i === last[1] + 1) { last[1] = i; } else { runs.push([i, i]); }
  }
  return runs;
}

// ── Definition site lookup (F30-FR-13) ───────────────────────────────────────

export interface DefinitionSite {
  name: string;
  /** Span of the token under the cursor — a definition key or a `$ref` string. */
  span: SourceSpan;
  /** Which container the definition lives in. */
  container: DefContainer;
}

/**
 * The definition addressed at `offset`, whether the cursor sits on the
 * definition's own key or on a `$ref` into this document that targets it. This
 * is what lets the editor's rename and find-references gestures work from
 * either end.
 */
export function definitionAt(text: string, offset: number): DefinitionSite | undefined {
  const root = parse(text);
  if (!root) { return undefined; }
  const containers = containersOf(root);
  if (!containers.length) { return undefined; }

  // On a definition's own key?
  for (const container of containers) {
    for (const prop of properties(container.node)) {
      const key = keyNodeOf(prop);
      if (!key || typeof key.value !== 'string') { continue; }
      if (offset >= key.offset && offset <= key.offset + key.length) {
        return { name: key.value, span: { start: key.offset, end: key.offset + key.length }, container: container.name };
      }
    }
  }

  // On a `$ref` pointing into a container?
  const rootId = rootIdOf(root);
  let hit: DefinitionSite | undefined;
  forEachRef(root, (ref, node) => {
    if (hit) { return; }
    if (offset < node.offset || offset > node.offset + node.length) { return; }
    const segs = selfSegments(ref, rootId);
    const container = segs && segs.length >= 2 ? containers.find(c => c.name === segs[0]) : undefined;
    if (!container || !propertyNamed(container.node, segs![1])) { return; }
    hit = { name: segs![1], span: { start: node.offset, end: node.offset + node.length }, container: container.name };
  });
  return hit;
}

/** Span of a definition's key token, for a rename or a reference listing. */
export function definitionKeySpan(text: string, name: string, spelling?: DefContainer): SourceSpan | undefined {
  const root = parse(text);
  if (!root) { return undefined; }
  const container = containerFor(root, name, spelling);
  const key = container && keyNodeOf(propertyNamed(container.node, name) as Node);
  if (!key) { return undefined; }
  return { start: key.offset, end: key.offset + key.length };
}
