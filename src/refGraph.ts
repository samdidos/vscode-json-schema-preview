// F24 — $ref dependency graph. Pure and VS Code-free: walks a parsed schema and
// builds a directed graph of its $ref dependencies (definitions and external
// endpoints), detects same-document cycles, lays the graph out in
// breadth-first layers from the root, and renders it as an escaped, script-free
// SVG plus a text adjacency list. The webview panel is the only VS Code-bound
// part and lives in RefGraphPanel.

import { isObject, parseJsonPointer, resolvePointer, refKind, parseRef } from './schemaPointer';
import { sanitizeHtml } from './webviewUtils';
import type { DocResolver } from './schemaBundler';

type RefNodeKind = 'root' | 'definition' | 'relative' | 'remote' | 'unresolved' | 'error';

interface RefNode {
  id: string;
  label: string;
  kind: RefNodeKind;
  /** The subschema's `type` (a `type` array joined with `' | '`), when known (F24-FR-13). */
  type?: string;
  /** The subschema's `description`, when known (F24-FR-13); rendered truncated. */
  description?: string;
  /** Origin recovered from a bundled-in definition's `$comment` (F14-FR-10's
   *  `Bundled from <id>` convention), when present (F24-FR-14). */
  sourceUrl?: string;
}
interface RefEdge {
  from: string;
  to: string;
  ref: string;
}
/** A failed external-document resolution recorded during `expandRefGraph` (F24-FR-12). */
interface ExternalError {
  ref: string;
  message: string;
  /** Set when the failure looks like an auth challenge, so the caller can
   *  offer to configure credentials for this host (F07), deduped by caller. */
  authUrl?: string;
}
export interface RefGraph {
  nodes: RefNode[];
  edges: RefEdge[];
  /** Local ref strings whose pointer target does not exist in the document. */
  unresolved: string[];
  /** External documents that failed to resolve during expansion (F24-FR-12). */
  errors: ExternalError[];
}

const ROOT_ID = '#';

/** RFC 6901 escape for a pointer segment. */
function escapePtr(seg: string): string {
  return seg.replace(/~/g, '~0').replace(/\//g, '~1');
}

interface NodeDetails {
  type?: string;
  description?: string;
  sourceUrl?: string;
}

/** A subschema's `type` as one display string, or undefined when absent/malformed. */
function typeOf(schema: unknown): string | undefined {
  if (!isObject(schema)) { return undefined; }
  const t = schema.type;
  if (typeof t === 'string') { return t; }
  if (Array.isArray(t) && t.length && t.every((x) => typeof x === 'string')) {
    return (t as string[]).join(' | ');
  }
  return undefined;
}

// F14-FR-10's convention for recording a bundled definition's source.
const ORIGIN_RE = /Bundled from (\S.*)$/;

/** Recover a bundled-in definition's origin from its `$comment`, if present (F24-FR-14). */
function originOf(schema: unknown): string | undefined {
  if (!isObject(schema) || typeof schema.$comment !== 'string') { return undefined; }
  return ORIGIN_RE.exec(schema.$comment)?.[1];
}

/** Extract the display details (F24-FR-13/14) a node should carry for `schema`. */
function detailsOf(schema: unknown): NodeDetails {
  if (!isObject(schema)) { return {}; }
  return {
    type: typeOf(schema),
    description: typeof schema.description === 'string' ? schema.description : undefined,
    sourceUrl: originOf(schema),
  };
}

/** Merge `schema`'s details onto an already-`ensure`d node, without clobbering
 *  a previously-found detail with an absent one from a later, thinner pass. */
function mergeDetails(node: RefNode, schema: unknown): void {
  const details = detailsOf(schema);
  if (details.type !== undefined) { node.type = details.type; }
  if (details.description !== undefined) { node.description = details.description; }
  if (details.sourceUrl !== undefined) { node.sourceUrl = details.sourceUrl; }
}

/**
 * Build the directed $ref graph of `schema` (F24-FR-04/05). Nodes: the root,
 * each $defs/definitions entry, and each distinct external target. Edges run
 * from the nearest enclosing named node to the ref target. Never throws.
 */
export function buildRefGraph(schema: unknown): RefGraph {
  const nodes = new Map<string, RefNode>();
  const edges: RefEdge[] = [];
  const edgeKeys = new Set<string>();
  const unresolved: string[] = [];

  const ensure = (id: string, label: string, kind: RefNodeKind): void => {
    if (!nodes.has(id)) { nodes.set(id, { id, label, kind }); }
  };
  const applyDetails = (id: string, value: unknown): void => {
    const node = nodes.get(id);
    if (node) { mergeDetails(node, value); }
  };
  ensure(ROOT_ID, '(root)', 'root');
  applyDetails(ROOT_ID, schema);

  const addEdge = (from: string, to: string, ref: string): void => {
    const key = `${from} ${to} ${ref}`;
    if (edgeKeys.has(key)) { return; }
    edgeKeys.add(key);
    edges.push({ from, to, ref });
  };

  const recurse = (value: unknown, ownerId: string): void => {
    if (Array.isArray(value)) {
      for (const v of value) { recurse(v, ownerId); }
      return;
    }
    if (!isObject(value)) { return; }

    const ref = value.$ref;
    if (typeof ref === 'string') {
      const target = classifyTarget(ref, schema);
      ensure(target.id, target.label, target.kind);
      applyDetails(target.id, target.schema);
      if (target.kind === 'unresolved') { unresolved.push(ref); }
      addEdge(ownerId, target.id, ref);
    }

    for (const [key, sub] of Object.entries(value)) {
      if (key === '$ref') { continue; }
      if ((key === '$defs' || key === 'definitions') && isObject(sub)) {
        for (const [name, defSchema] of Object.entries(sub)) {
          const childId = `#/${key}/${escapePtr(name)}`;
          ensure(childId, name, 'definition');
          applyDetails(childId, defSchema);
          recurse(defSchema, childId);
        }
      } else {
        recurse(sub, ownerId);
      }
    }
  };

  recurse(schema, ROOT_ID);
  return { nodes: [...nodes.values()], edges, unresolved, errors: [] };
}

interface Target { id: string; label: string; kind: RefNodeKind; schema?: unknown; }

/** Resolve a raw `$ref` string to its graph node id/label/kind (+ its target
 *  subschema, when local, so the caller can attach type/description/origin). */
function classifyTarget(ref: string, schema: unknown): Target {
  const kind = refKind(ref);
  if (kind === 'local') {
    const fragment = parseRef(ref).fragment;
    const segments = parseJsonPointer(fragment);
    if (segments.length === 0) { return { id: ROOT_ID, label: '(root)', kind: 'root', schema }; }
    const id = `#${fragment.startsWith('#') ? fragment.slice(1) : fragment}`;
    const target = resolvePointer(schema, segments);
    return {
      id,
      label: segments[segments.length - 1],
      kind: target === undefined ? 'unresolved' : 'definition',
      schema: target,
    };
  }
  const uri = parseRef(ref).uri;
  return { id: uri, label: uri, kind };
}

/**
 * Return one same-document reference cycle as a list of node ids (F24-FR-06),
 * or undefined when the graph among internal nodes is acyclic. External nodes
 * are terminal and never part of a cycle.
 */
export function detectCycle(graph: RefGraph): string[] | undefined {
  const out = new Map<string, string[]>();
  for (const e of graph.edges) {
    (out.get(e.from) ?? out.set(e.from, []).get(e.from)!).push(e.to);
  }
  const state = new Map<string, 0 | 1 | 2>(); // 0/undef=white, 1=grey, 2=black
  const stack: string[] = [];

  const dfs = (id: string): string[] | undefined => {
    state.set(id, 1);
    stack.push(id);
    for (const next of out.get(id) ?? []) {
      if (state.get(next) === 1) {
        // Back-edge: the cycle is stack[idx..] + next.
        const idx = stack.indexOf(next);
        return [...stack.slice(idx), next];
      }
      if (!state.get(next)) {
        const found = dfs(next);
        if (found) { return found; }
      }
    }
    stack.pop();
    state.set(id, 2);
    return undefined;
  };

  for (const node of graph.nodes) {
    if (!state.get(node.id)) {
      const found = dfs(node.id);
      if (found) { return found; }
    }
  }
  return undefined;
}

interface LayoutNode extends RefNode {
  layer: number;
  row: number;
  x: number;
  y: number;
}
export interface GraphLayout {
  nodes: LayoutNode[];
  edges: RefEdge[];
  width: number;
  height: number;
}

const COL_W = 260;
const ROW_H = 70;
const NODE_W = 200;
const NODE_H = 44;
const PAD = 20;

/**
 * Lay nodes out in breadth-first layers from the root (F24-FR-07); nodes
 * unreachable from the root are placed in a trailing layer so isolated
 * definitions still appear.
 */
export function layoutGraph(graph: RefGraph): GraphLayout {
  const adj = new Map<string, string[]>();
  for (const e of graph.edges) {
    (adj.get(e.from) ?? adj.set(e.from, []).get(e.from)!).push(e.to);
  }
  const layer = new Map<string, number>();
  const queue: string[] = [ROOT_ID];
  layer.set(ROOT_ID, 0);
  while (queue.length) {
    const id = queue.shift()!;
    for (const next of adj.get(id) ?? []) {
      if (!layer.has(next)) {
        layer.set(next, layer.get(id)! + 1);
        queue.push(next);
      }
    }
  }
  // Unreachable nodes go one layer past the deepest reached layer.
  const maxReached = Math.max(0, ...layer.values());
  for (const node of graph.nodes) {
    if (!layer.has(node.id)) { layer.set(node.id, maxReached + 1); }
  }

  const rowByLayer = new Map<number, number>();
  const nodes: LayoutNode[] = graph.nodes.map((n) => {
    const l = layer.get(n.id)!;
    const row = rowByLayer.get(l) ?? 0;
    rowByLayer.set(l, row + 1);
    return {
      ...n,
      layer: l,
      row,
      x: PAD + l * COL_W,
      y: PAD + row * ROW_H,
    };
  });

  const maxLayer = Math.max(0, ...nodes.map((n) => n.layer));
  const maxRow = Math.max(0, ...[...rowByLayer.values()]) - 1;
  return {
    nodes,
    edges: graph.edges,
    width: PAD * 2 + maxLayer * COL_W + NODE_W,
    height: PAD * 2 + Math.max(0, maxRow) * ROW_H + NODE_H,
  };
}

const KIND_SHAPE: Record<RefNodeKind, string> = {
  root: 'rect',
  definition: 'rect',
  relative: 'file',
  remote: 'globe',
  unresolved: 'warn',
  error: 'warn',
};

/** Render the laid-out graph as an escaped, script-free SVG string (F24-NFR-02). */
export function renderGraphSvg(layout: GraphLayout): string {
  const pos = new Map(layout.nodes.map((n) => [n.id, n]));
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${layout.width}" height="${layout.height}" ` +
      `viewBox="0 0 ${layout.width} ${layout.height}" role="img" aria-label="Schema $ref dependency graph">`,
  ];

  // Edges first, so nodes draw on top.
  for (const e of layout.edges) {
    const a = pos.get(e.from);
    const b = pos.get(e.to);
    if (!a || !b) { continue; }
    const x1 = a.x + NODE_W;
    const y1 = a.y + NODE_H / 2;
    const x2 = b.x;
    const y2 = b.y + NODE_H / 2;
    parts.push(
      `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" class="edge" ` +
        `style="stroke:var(--vscode-editorLineNumber-foreground,#888888)" stroke-width="1"><title>${sanitizeHtml(e.ref)}</title></line>`,
    );
  }

  for (const n of layout.nodes) {
    const shape = KIND_SHAPE[n.kind];
    const dashed = n.kind === 'unresolved' || n.kind === 'error' ? ' stroke-dasharray="4 3"' : '';
    // Theme colours where the SVG is shown in VS Code (S06-SR-08), the dark
    // palette as fallback in a standalone file. Kind is also carried by the
    // label prefix and dashing, never by colour alone (S06-SR-07).
    const fill = n.kind === 'root'
      ? 'var(--vscode-editor-selectionBackground,#2d3b52)'
      : n.kind === 'unresolved' || n.kind === 'error'
        ? 'var(--vscode-inputValidation-errorBackground,#4a2d2d)'
        : 'var(--vscode-editorWidget-background,#252526)';
    const prefix = shape === 'globe' ? '⌾ ' : shape === 'file' ? '▤ ' : shape === 'warn' ? '⚠ ' : '';
    const detail = detailSummary(n);
    parts.push(
      `<g>` +
        `<rect x="${n.x}" y="${n.y}" width="${NODE_W}" height="${NODE_H}" rx="4" ` +
        `style="fill:${fill};stroke:var(--vscode-editorWidget-border,#6a6a6a)"${dashed} />` +
        `<text x="${n.x + 8}" y="${n.y + 18}" style="fill:var(--vscode-editor-foreground,#d4d4d4)" font-size="12" ` +
        `font-family="sans-serif">${sanitizeHtml(prefix + truncate(n.label, 24))}</text>` +
        (detail
          ? `<text x="${n.x + 8}" y="${n.y + 34}" style="fill:var(--vscode-descriptionForeground,#9d9d9d)" font-size="10" ` +
            `font-family="sans-serif">${sanitizeHtml(truncate(detail, 36))}</text>`
          : '') +
        `</g>`,
    );
  }
  parts.push('</svg>');
  return parts.join('\n');
}

function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** Node subtitle combining `type`, `description`, and a recovered bundled
 *  origin (F24-FR-13/14) — undefined when the node carries none of them. */
function detailSummary(n: RefNode): string | undefined {
  const bits: string[] = [];
  if (n.type) { bits.push(n.type); }
  if (n.description) { bits.push(n.description); }
  const typeDesc = bits.join(' — ');
  if (n.sourceUrl) { return typeDesc ? `${typeDesc} · ${n.sourceUrl}` : n.sourceUrl; }
  return typeDesc || undefined;
}

const KIND_LABEL: Record<RefNodeKind, string> = {
  root: 'root',
  definition: 'definition',
  relative: 'file',
  remote: 'remote',
  unresolved: 'unresolved',
  error: 'error',
};

/** Text adjacency list (S06 text-first companion to the diagram). */
export function renderAdjacencyList(graph: RefGraph): string {
  const byFrom = new Map<string, RefEdge[]>();
  for (const e of graph.edges) {
    (byFrom.get(e.from) ?? byFrom.set(e.from, []).get(e.from)!).push(e);
  }
  const labelOf = new Map(graph.nodes.map((n) => [n.id, n.label]));
  const lines: string[] = [];
  for (const node of graph.nodes) {
    const outs = byFrom.get(node.id) ?? [];
    const kind = KIND_LABEL[node.kind];
    const head = `${node.label} [${kind}]${adjacencyDetail(node)}`;
    if (outs.length === 0) {
      lines.push(`${head} → (no references)`);
    } else {
      const targets = outs.map((e) => labelOf.get(e.to) ?? e.to).join(', ');
      lines.push(`${head} → ${targets}`);
    }
  }
  return lines.join('\n');
}

/** `renderAdjacencyList`'s per-node suffix: `" (type — truncated description) [via url]"`. */
function adjacencyDetail(n: RefNode): string {
  const bits: string[] = [];
  if (n.type) { bits.push(n.type); }
  if (n.description) { bits.push(truncate(n.description, 60)); }
  const desc = bits.length ? ` (${bits.join(' — ')})` : '';
  const src = n.sourceUrl ? ` [via ${n.sourceUrl}]` : '';
  return desc + src;
}

/** One-line summary of the graph for the notification/panel header. */
export function summarizeGraph(graph: RefGraph): string {
  const defs = graph.nodes.filter((n) => n.kind === 'definition').length;
  const external = graph.nodes.filter((n) => n.kind === 'relative' || n.kind === 'remote').length;
  const parts = [`${graph.edges.length} references`, `${defs} definitions`, `${external} external`];
  if (graph.unresolved.length) { parts.push(`${graph.unresolved.length} unresolved`); }
  if (graph.errors.length) { parts.push(`${graph.errors.length} failed`); }
  if (detectCycle(graph)) { parts.push('cyclic'); }
  return parts.join(', ');
}

// ── Opt-in external resolution (F24-FR-08–12) ────────────────────────────────
//
// buildRefGraph() above never fetches anything (F24-NFR-03). expandRefGraph()
// is the separate, opt-in step: given a caller-supplied DocResolver (F14's
// resolver contract — auth/cache/timeout are the caller's concern), it fetches
// each external node up to `maxDepth` document hops from the root, walking
// each fetched document's own $defs/definitions and further $refs the same
// way buildRefGraph walks the root document. Nodes/edges are merged into a
// copy of the input graph; detectCycle() then works unchanged since a
// cross-document cycle is just another back-edge in the merged graph.

export interface ExpandOptions {
  /** Document hops from the root to fetch before leaving the rest as unfetched
   *  terminal nodes (F24-FR-10). Default 3. */
  maxDepth?: number;
  /** Cap on distinct documents fetched in one pass (F24-NFR-04). Default 100. */
  maxDocs?: number;
}

const DEFAULT_MAX_DEPTH = 3;
const DEFAULT_MAX_DOCS = 100;

interface ExpandCtx {
  ensure: (id: string, label: string, kind: RefNodeKind) => void;
  applyDetails: (id: string, schema: unknown) => void;
  addEdge: (from: string, to: string, ref: string) => void;
  unresolved: string[];
  errors: ExternalError[];
  /** Resolver's canonical doc id → the graph node id representing that
   *  document, so a document reached twice is reused, not re-walked. */
  docNodeIdByCanonical: Map<string, string>;
  resolve: DocResolver;
  maxDepth: number;
  maxDocs: number;
  docCount: { n: number };
}

function authUrlOf(e: unknown): string | undefined {
  if (!(e instanceof Error) || e.name !== 'AuthRequiredError') { return undefined; }
  const url = (e as unknown as { url?: unknown }).url;
  return typeof url === 'string' ? url : undefined;
}

/** True for the cancellation sentinel a `DocResolver` wrapped with a
 *  cancellation token throws (matches `SchemaBundleCommand.trackProgress`'s
 *  `{ name: 'Canceled', message: 'Canceled' }`). Cancellation must abort the
 *  whole expansion, unlike an ordinary per-document fetch failure (F24-FR-12). */
function isCanceled(e: unknown): boolean {
  return e instanceof Error && (e.name === 'Canceled' || e.message === 'Canceled');
}

/**
 * Fetch `ref`'s target (relative to `docId`, the current document) and queue
 * it for walking at `depth + 1`, unless the depth/doc cap is already spent —
 * in which case it's left as an unfetched terminal node exactly like the
 * local-only graph (F24-FR-10). A resolution failure becomes an error node
 * (F24-FR-12) rather than aborting the pass.
 */
async function resolveExternal(ref: string, uri: string, kind: RefNodeKind, ownerId: string, docId: string, depth: number, ctx: ExpandCtx): Promise<void> {
  if (depth >= ctx.maxDepth || ctx.docCount.n >= ctx.maxDocs) {
    const termId = `${docId}::${ref}`;
    ctx.ensure(termId, uri, kind);
    ctx.addEdge(ownerId, termId, ref);
    return;
  }

  ctx.docCount.n++;
  let resolved;
  try {
    resolved = await ctx.resolve(uri, docId);
  } catch (e) {
    if (isCanceled(e)) { throw e; }
    const errId = `${docId}::err:${ref}`;
    ctx.ensure(errId, uri, 'error');
    ctx.addEdge(ownerId, errId, ref);
    ctx.errors.push({ ref, message: e instanceof Error ? e.message : String(e), authUrl: authUrlOf(e) });
    return;
  }

  const existing = ctx.docNodeIdByCanonical.get(resolved.id);
  if (existing) {
    ctx.addEdge(ownerId, existing, ref);
    return;
  }
  ctx.docNodeIdByCanonical.set(resolved.id, resolved.id);
  ctx.ensure(resolved.id, resolved.id, kind);
  ctx.applyDetails(resolved.id, resolved.schema);
  ctx.addEdge(ownerId, resolved.id, ref);
  await walkDoc(resolved.schema, resolved.id, resolved.id, resolved.schema, depth + 1, ctx);
}

/** Walk a single fetched document's $ref graph, namespaced under `docId` so
 *  its $defs/pointers never collide with the root document's or another
 *  fetched document's ids. Mirrors buildRefGraph's own recursion. */
async function walkDoc(value: unknown, ownerId: string, docId: string, docRoot: unknown, depth: number, ctx: ExpandCtx): Promise<void> {
  if (Array.isArray(value)) {
    for (const v of value) { await walkDoc(v, ownerId, docId, docRoot, depth, ctx); }
    return;
  }
  if (!isObject(value)) { return; }

  const ref = value.$ref;
  if (typeof ref === 'string') {
    const kind = refKind(ref);
    if (kind === 'local') {
      const fragment = parseRef(ref).fragment;
      const segments = parseJsonPointer(fragment);
      if (segments.length === 0) {
        ctx.addEdge(ownerId, docId, ref);
      } else {
        const id = `${docId}#${fragment.startsWith('#') ? fragment.slice(1) : fragment}`;
        const target = resolvePointer(docRoot, segments);
        const exists = target !== undefined;
        ctx.ensure(id, segments[segments.length - 1], exists ? 'definition' : 'unresolved');
        ctx.applyDetails(id, target);
        if (!exists) { ctx.unresolved.push(`${docId}${fragment}`); }
        ctx.addEdge(ownerId, id, ref);
      }
    } else {
      await resolveExternal(ref, parseRef(ref).uri, kind, ownerId, docId, depth, ctx);
    }
  }

  for (const [key, sub] of Object.entries(value)) {
    if (key === '$ref') { continue; }
    if ((key === '$defs' || key === 'definitions') && isObject(sub)) {
      for (const [name, defSchema] of Object.entries(sub)) {
        const childId = `${docId}#/${key}/${escapePtr(name)}`;
        ctx.ensure(childId, name, 'definition');
        ctx.applyDetails(childId, defSchema);
        await walkDoc(defSchema, childId, docId, docRoot, depth, ctx);
      }
    } else {
      await walkDoc(sub, ownerId, docId, docRoot, depth, ctx);
    }
  }
}

/**
 * Opt-in expansion of `local` (a graph already built by buildRefGraph):
 * fetches each external node via `resolve` and walks its content, up to
 * `opts.maxDepth` document hops, reusing an already-fetched document when
 * reached again (F24-FR-11) and recording a per-document failure as an error
 * node instead of aborting (F24-FR-12). Never mutates `local`.
 */
export async function expandRefGraph(local: RefGraph, resolve: DocResolver, opts: ExpandOptions = {}): Promise<RefGraph> {
  const maxDepth = Math.max(1, opts.maxDepth ?? DEFAULT_MAX_DEPTH);
  const maxDocs = opts.maxDocs ?? DEFAULT_MAX_DOCS;

  const nodes = new Map(local.nodes.map((n) => [n.id, n]));
  const edges: RefEdge[] = [...local.edges];
  const edgeKeys = new Set(edges.map((e) => `${e.from} ${e.to} ${e.ref}`));
  const unresolved = [...local.unresolved];
  const errors: ExternalError[] = [...local.errors];
  const docNodeIdByCanonical = new Map<string, string>();

  const ctx: ExpandCtx = {
    ensure: (id, label, kind) => { if (!nodes.has(id)) { nodes.set(id, { id, label, kind }); } },
    applyDetails: (id, schema) => {
      const node = nodes.get(id);
      if (node) { mergeDetails(node, schema); }
    },
    addEdge: (from, to, ref) => {
      const key = `${from} ${to} ${ref}`;
      if (edgeKeys.has(key)) { return; }
      edgeKeys.add(key);
      edges.push({ from, to, ref });
    },
    unresolved,
    errors,
    docNodeIdByCanonical,
    resolve,
    maxDepth,
    maxDocs,
    docCount: { n: 0 },
  };

  const externalNodes = local.nodes.filter((n) => n.kind === 'relative' || n.kind === 'remote');
  for (const node of externalNodes) {
    if (ctx.docCount.n >= maxDocs) { break; }
    ctx.docCount.n++;
    let resolved;
    try {
      resolved = await resolve(node.id, '');
    } catch (e) {
      if (isCanceled(e)) { throw e; }
      nodes.set(node.id, { ...node, kind: 'error' });
      errors.push({ ref: node.id, message: e instanceof Error ? e.message : String(e), authUrl: authUrlOf(e) });
      continue;
    }
    if (docNodeIdByCanonical.has(resolved.id)) { continue; }
    docNodeIdByCanonical.set(resolved.id, node.id);
    ctx.applyDetails(node.id, resolved.schema);
    await walkDoc(resolved.schema, node.id, resolved.id, resolved.schema, 1, ctx);
  }

  return { nodes: [...nodes.values()], edges, unresolved, errors };
}

/**
 * The question asked before resolving a graph's external references
 * (F24-FR-08), or undefined when there are none. Local files are only read;
 * only remote URLs are fetched over the network, so the question says which
 * is which instead of calling everything "network".
 */
export function externalRefsQuestion(graph: Pick<RefGraph, 'nodes'>): string | undefined {
  const files = graph.nodes.filter(n => n.kind === 'relative').length;
  const urls = graph.nodes.filter(n => n.kind === 'remote').length;
  if (!files && !urls) { return undefined; }
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const parts = [
    ...(files ? [plural(files, 'local file', 'local files')] : []),
    ...(urls ? [plural(urls, 'remote URL', 'remote URLs')] : []),
  ];
  const how = urls
    ? (files ? 'Read the files and fetch the URLs over the network' : 'Fetch them over the network')
    : 'Read them';
  return `This schema references ${parts.join(' and ')}. ${how} to include their contents in the graph?`;
}
