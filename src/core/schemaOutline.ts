// F31 — schema-aware document outline. Pure and VS Code-free: builds a symbol
// tree from schema source so the Outline view, breadcrumbs, Go-to-Symbol and
// sticky scroll all read the *schema's* shape (a property, its type, whether it
// is required) rather than the document's (`properties` → key → `type`).
//
// Reuses the linter's offset-carrying tree (F17), which already normalises JSON
// and YAML into one shape, so this module works for both without a second parser.

import { buildSchemaTree, type TreeNode } from './schemaLinter';
import { describeType } from './schemaTypeLabel';
import { parseRef, parseJsonPointer, type SourceSpan } from './schemaPointer';

/** Symbol kinds the provider maps onto `vscode.SymbolKind` (F31-FR-08). */
export type OutlineKind =
  | 'schema' | 'section' | 'object' | 'array' | 'string'
  | 'number' | 'boolean' | 'null' | 'ref' | 'unknown';

export interface OutlineNode {
  name: string;
  /** Effective type, plus a required marker (F31-FR-03). */
  detail: string;
  kind: OutlineKind;
  /** Full source range of the entry. */
  span: SourceSpan;
  /** Range to reveal when the symbol is selected — the property key. */
  selectionSpan: SourceSpan;
  children: OutlineNode[];
}

/** Depth cap so a self-referential or pathological schema cannot hang the host
 *  (F31-NFR-02). Deeper than any hand-written schema nests in practice. */
const MAX_DEPTH = 20;

const DEF_CONTAINERS = ['$defs', 'definitions'] as const;

/** How many `$ref` expansions may nest on one path (F31-FR-10). */
const MAX_REF_EXPANSIONS = 3;
/** Default time all relative-file reads of one build may take (F31-FR-11, F31-NFR-03). */
const DEFAULT_FILE_BUDGET_MS = 50;
/**
 * Symbols all expansions of one build may add. Expansions multiply — n refs
 * per level, three levels deep — so without a cap a large, reference-dense
 * schema could build millions of symbols (F31-NFR-02/03). Past it, a `$ref`
 * stays a leaf.
 */
const MAX_EXPANDED_SYMBOLS = 2000;

/** A schema file another file's `$ref` names, read for expansion (F31-FR-11). */
export interface OutlineFile {
  /** Canonical id (absolute path), so a file is read and parsed once per build. */
  id: string;
  text: string;
  languageId: string;
}

export interface OutlineOptions {
  /** `jsonschema.outline.expandRefs`: show `$ref` targets inline (F31-FR-10). */
  expandRefs?: boolean;
  /**
   * Read the relative-file `ref` named in the file `fromId` (undefined: the
   * outlined document), or return undefined when it cannot be read. Without a
   * loader, relative-file refs stay leaves. Never called for a remote ref.
   */
  loadFile?: (ref: string, fromId: string | undefined) => OutlineFile | undefined;
  /** Time all file reads of one build may take, in ms (F31-FR-11). */
  fileBudgetMs?: number;
  /** Clock, injected for tests. */
  now?: () => number;
}

/** A document whose tree a `$ref` resolves in: the outlined one (`id` undefined) or another file. */
interface DocCtx {
  root: TreeNode;
  id: string | undefined;
}

/** What a walk carries down: the reference expansion state, when enabled. */
interface WalkCtx {
  expansion?: {
    opts: OutlineOptions;
    deadline: number;
    files: Map<string, DocCtx | undefined>;
    /** Symbols expansions may still add (see {@link MAX_EXPANDED_SYMBOLS}). */
    symbolsLeft: number;
  };
  doc?: DocCtx;
  /** Targets being expanded higher on this path (F31-FR-10). */
  stack: string[];
  /** Inside another file's tree its offsets mean nothing here: every symbol
   *  takes the span of the `$ref` that led into it (F31-FR-11). */
  anchor?: SourceSpan;
}

type ObjectNode = Extract<TreeNode, { kind: 'object' }>;

function isObjectNode(node: TreeNode | undefined): node is ObjectNode {
  return node?.kind === 'object';
}

function propOf(node: ObjectNode, key: string): TreeNode | undefined {
  return node.props.find(p => p.key === key)?.value;
}

function stringProp(node: ObjectNode, key: string): string | undefined {
  const value = propOf(node, key);
  return value?.kind === 'scalar' && typeof value.value === 'string' ? value.value : undefined;
}

function spanOf(node: TreeNode): SourceSpan {
  return { start: node.offset, end: node.offset + node.length };
}

/**
 * Project only the keys {@link describeType} reads, to a bounded depth. Keeps
 * detail rendering O(1) per symbol instead of converting whole subtrees.
 */
function shallowProjection(node: TreeNode, depth = 2): unknown {
  if (node.kind === 'scalar') { return node.value; }
  if (depth <= 0) { return node.kind === 'array' ? [] : {}; }
  if (node.kind === 'array') { return node.items.map(item => shallowProjection(item, depth - 1)); }
  const out: Record<string, unknown> = {};
  for (const key of ['$ref', 'type', 'enum', 'properties', 'items'] as const) {
    const value = propOf(node, key);
    if (value !== undefined) { out[key] = shallowProjection(value, depth - 1); }
  }
  return out;
}

function kindFor(node: TreeNode | undefined): OutlineKind {
  if (!isObjectNode(node)) { return 'unknown'; }
  if (stringProp(node, '$ref')) { return 'ref'; }
  const type = propOf(node, 'type');
  const name = type?.kind === 'scalar' && typeof type.value === 'string'
    ? type.value
    : type?.kind === 'array' && type.items[0]?.kind === 'scalar' ? String(type.items[0].value) : undefined;
  switch (name) {
    case 'object': case 'array': case 'string': case 'boolean': case 'null': return name;
    case 'number': case 'integer': return 'number';
    default: return isObjectNode(propOf(node, 'properties')) ? 'object' : 'unknown';
  }
}

function detailFor(node: TreeNode | undefined, required: boolean): string {
  const type = isObjectNode(node) ? describeType(shallowProjection(node)) : 'any';
  return required ? `${type} · required` : type;
}

function requiredNames(node: ObjectNode): Set<string> {
  const required = propOf(node, 'required');
  if (required?.kind !== 'array') { return new Set(); }
  return new Set(
    required.items
      .filter(i => i.kind === 'scalar' && typeof i.value === 'string')
      .map(i => String((i as Extract<TreeNode, { kind: 'scalar' }>).value)),
  );
}

/**
 * Children contributed by one schema-position object: its own `properties`,
 * the element schema of an array (F31-FR-02), and the properties declared in
 * any `allOf`/`anyOf`/`oneOf` branch, which belong to the composing schema
 * (F31-FR-06).
 */
function childrenOf(schema: TreeNode | undefined, depth: number, ctx: WalkCtx): OutlineNode[] {
  if (!isObjectNode(schema) || depth >= MAX_DEPTH) { return []; }
  // A `$ref` is followed by F13, not expanded here (F31-FR-04), unless the
  // user opted into bounded, cycle-safe expansion (F31-FR-10/11).
  const ref = stringProp(schema, '$ref');
  if (ref !== undefined) { return expandRef(ref, schema, depth, ctx); }

  const out: OutlineNode[] = [];
  const props = propOf(schema, 'properties');
  if (isObjectNode(props)) {
    const required = requiredNames(schema);
    for (const entry of props.props) {
      out.push(symbolFor(entry.key, entry.value, {
        selectionSpan: ctx.anchor ?? { start: entry.keyOffset, end: entry.keyOffset + entry.keyLength },
        required: required.has(entry.key),
        depth: depth + 1,
      }, ctx));
    }
  }

  // Array elements contribute their properties under the array's own symbol.
  const items = propOf(schema, 'items');
  if (isObjectNode(items)) { out.push(...childrenOf(items, depth + 1, ctx)); }
  else if (items?.kind === 'array') {
    for (const item of items.items) { out.push(...childrenOf(item, depth + 1, ctx)); }
  }

  for (const keyword of ['allOf', 'anyOf', 'oneOf'] as const) {
    const branches = propOf(schema, keyword);
    if (branches?.kind !== 'array') { continue; }
    for (const branch of branches.items) { out.push(...childrenOf(branch, depth + 1, ctx)); }
  }

  return out;
}

/** The node a JSON Pointer fragment names in `root`, or undefined. */
function nodeAt(root: TreeNode, fragment: string): TreeNode | undefined {
  if (fragment !== '' && !fragment.startsWith('#/') && fragment !== '#') { return undefined; } // anchors are not pointers
  let node: TreeNode | undefined = root;
  for (const token of parseJsonPointer(fragment)) {
    if (node?.kind === 'object') { node = propOf(node, token); }
    else if (node?.kind === 'array' && /^\d+$/.test(token)) { node = node.items[Number(token)]; }
    else { return undefined; }
  }
  return node;
}

/**
 * F31-FR-10/11 — the children of a `$ref` target, as if it were written inline:
 * a same-document target from the tree it lives in, a relative-file target
 * from the file, read once per build and only while the budget lasts. At most
 * {@link MAX_REF_EXPANSIONS} expansions nest on one path, and a target already
 * being expanded higher on the path stays a leaf, so recursion ends. Remote
 * references are never expanded; nothing is fetched.
 */
function expandRef(ref: string, holder: ObjectNode, depth: number, ctx: WalkCtx): OutlineNode[] {
  const expansion = ctx.expansion;
  if (!expansion || !ctx.doc || ctx.stack.length >= MAX_REF_EXPANSIONS || expansion.symbolsLeft <= 0) { return []; }
  const { uri, fragment } = parseRef(ref);
  let doc: DocCtx | undefined = ctx.doc;
  if (uri !== '') {
    if (/^[a-z][a-z0-9+.-]*:/i.test(uri)) { return []; } // remote (or any absolute URI): never fetched
    doc = loadDoc(uri, ctx.doc.id, expansion);
  }
  if (!doc) { return []; }
  const key = `${doc.id ?? ''}${fragment || '#'}`;
  if (ctx.stack.includes(key)) { return []; }
  const target = nodeAt(doc.root, fragment);
  if (!target) { return []; }
  const anchor = ctx.anchor ?? (doc.id === undefined ? undefined : spanOf(holder));
  return childrenOf(target, depth + 1, { ...ctx, doc, stack: [...ctx.stack, key], anchor });
}

function loadDoc(uri: string, fromId: string | undefined, expansion: NonNullable<WalkCtx['expansion']>): DocCtx | undefined {
  const { loadFile, now = Date.now } = expansion.opts;
  if (!loadFile) { return undefined; }
  const cacheKey = `${fromId ?? ''}\u0000${uri}`;
  if (expansion.files.has(cacheKey)) { return expansion.files.get(cacheKey); }
  let doc: DocCtx | undefined;
  if (now() <= expansion.deadline) {
    try {
      const file = loadFile(uri, fromId);
      const root = file ? buildSchemaTree(file.text, file.languageId) : undefined;
      doc = file && root ? { root, id: file.id } : undefined;
    } catch {
      doc = undefined; // unreadable or unparsable: the reference stays a leaf
    }
  }
  expansion.files.set(cacheKey, doc);
  return doc;
}

function symbolFor(
  name: string,
  schema: TreeNode | undefined,
  opts: { selectionSpan: SourceSpan; required: boolean; depth: number },
  ctx: WalkCtx,
): OutlineNode {
  const span = ctx.anchor ?? (schema ? spanOf(schema) : opts.selectionSpan);
  if (ctx.expansion && ctx.stack.length > 0) { ctx.expansion.symbolsLeft--; }
  return {
    name,
    detail: detailFor(schema, opts.required),
    kind: kindFor(schema),
    span: { start: Math.min(opts.selectionSpan.start, span.start), end: span.end },
    selectionSpan: opts.selectionSpan,
    children: childrenOf(schema, opts.depth, ctx),
  };
}

/**
 * Build the outline for a schema document (F31-FR-01..08). Total: unparsable or
 * non-object text yields an empty outline rather than throwing.
 *
 * @param fallbackName Used as the root symbol's name when the schema has no
 *                     `title` — normally the file's base name.
 */
export function buildOutline(text: string, languageId: string, fallbackName = 'schema', opts: OutlineOptions = {}): OutlineNode[] {
  let root: TreeNode | undefined;
  try {
    root = buildSchemaTree(text, languageId);
  } catch {
    return [];
  }
  if (!isObjectNode(root)) { return []; }

  const now = opts.now ?? Date.now;
  const ctx: WalkCtx = {
    stack: [],
    doc: { root, id: undefined },
    expansion: opts.expandRefs
      ? { opts, deadline: now() + (opts.fileBudgetMs ?? DEFAULT_FILE_BUDGET_MS), files: new Map(), symbolsLeft: MAX_EXPANDED_SYMBOLS }
      : undefined,
  };
  const children = childrenOf(root, 0, ctx);

  // $defs/definitions as one sibling section, so a definition-heavy schema is
  // navigable without hunting for them (F31-FR-05).
  for (const containerName of DEF_CONTAINERS) {
    const entry = root.props.find(p => p.key === containerName);
    if (!entry || !isObjectNode(entry.value)) { continue; }
    const keySpan = { start: entry.keyOffset, end: entry.keyOffset + entry.keyLength };
    children.push({
      name: containerName,
      detail: `${entry.value.props.length} definition${entry.value.props.length === 1 ? '' : 's'}`,
      kind: 'section',
      span: { start: keySpan.start, end: entry.value.offset + entry.value.length },
      selectionSpan: keySpan,
      children: entry.value.props.map(def => symbolFor(def.key, def.value, {
        selectionSpan: { start: def.keyOffset, end: def.keyOffset + def.keyLength },
        required: false,
        depth: 1,
      }, ctx)),
    });
    break; // one container per document; `$defs` wins when both are present
  }

  return [{
    name: stringProp(root, 'title') ?? fallbackName,
    detail: stringProp(root, '$id') ?? '',
    kind: 'schema',
    span: spanOf(root),
    selectionSpan: spanOf(root),
    children,
  }];
}
