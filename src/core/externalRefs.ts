// F03-FR-19 — load the documents a schema's external `$ref`s name, so the Ajv
// pipeline (ajvFactory.compileSchema) can resolve them. Pure and VS Code-free:
// the caller supplies the loader, which decides what may be read (disk, cache,
// network) — the editor, the workspace sweep and the CLI each pass their own.
//
// Two locations are tracked for every document. The *logical* URI is what Ajv
// resolves a reference against: the document's `$id` when it declares one,
// else where it was loaded from. The *physical* location is where it was
// actually read. They differ for the common layout where a local schema
// declares `"$id": "https://example.com/schemas/a.json"` and references
// `./b.json` sitting next to it on disk: Ajv asks for
// `https://example.com/schemas/b.json`, and the loader tries the file beside
// `a.json` first.

import { pathToFileURL } from 'url';
import { normaliseDraft, customMetaSchemaUri } from './ajvFactory';
import { metaSchemaFallbackNotice } from './dialects';

/** Reads one document by absolute URI (`file:` or `http(s):`); throws on failure. */
export type DocumentLoader = (uri: string) => Promise<unknown>;

export interface ExternalRefs {
  /** Loaded documents by the URI Ajv resolves them under (no fragment). */
  documents: Map<string, unknown>;
  /** One line per reference target that could not be loaded. */
  failures: string[];
  /**
   * F03-FR-24 — set when the schema's `$schema` names a custom meta-schema
   * that could not be loaded: the one line to tell the user that validation
   * fell back to the draft inferred from the schema's keywords.
   */
  metaSchemaNotice?: string;
}

/** Most documents followed from one root — a guard against runaway graphs. */
export const MAX_EXTERNAL_DOCUMENTS = 50;

const DATA_KEYWORDS = new Set(['enum', 'const', 'default', 'examples']);
/** Meta-schemas every Ajv dialect already knows; never fetched. */
const META_SCHEMA = /^https?:\/\/json-schema\.org\//i;

/** `file:` URI for an absolute filesystem path. */
export function fileUri(absPath: string): string {
  return pathToFileURL(absPath).href;
}

function withoutFragment(uri: string): string {
  const hash = uri.indexOf('#');
  return hash === -1 ? uri : uri.slice(0, hash);
}

function resolveUri(ref: string, base: string): string | undefined {
  try { return withoutFragment(new URL(ref, base).href); } catch { return undefined; }
}

interface Found {
  /** `$ref` targets, resolved against the logical base in force where they appear. */
  logical: string[];
  /** The same targets resolved against the physical location. */
  physical: string[];
  /** Every `$id` the document declares, resolved — targets satisfied internally. */
  ids: Set<string>;
}

/** Collect the external references and embedded ids of one document. */
function scan(doc: unknown, logicalBase: string, physicalBase: string): Found {
  const found: Found = { logical: [], physical: [], ids: new Set() };
  const walk = (node: unknown, logical: string, physical: string, depth: number): void => {
    if (depth > 128 || node === null || typeof node !== 'object') { return; }
    if (Array.isArray(node)) { node.forEach(n => walk(n, logical, physical, depth + 1)); return; }
    const obj = node as Record<string, unknown>;
    const id = typeof obj.$id === 'string' ? obj.$id : undefined;
    if (id) {
      const resolved = resolveUri(id, logical);
      if (resolved) { found.ids.add(resolved); logical = resolved; }
    }
    if (typeof obj.$ref === 'string' && !obj.$ref.startsWith('#')) {
      const target = resolveUri(obj.$ref, logical);
      const located = resolveUri(obj.$ref, physical);
      if (target && located) { found.logical.push(target); found.physical.push(located); }
    }
    for (const [key, value] of Object.entries(obj)) {
      if (!DATA_KEYWORDS.has(key)) { walk(value, logical, physical, depth + 1); }
    }
  };
  walk(doc, logicalBase, physicalBase, 0);
  return found;
}

/**
 * Load every document reachable through external `$ref`s from `root`, whose
 * own location is `rootUri` (F03-FR-19). Breadth-first, each document once,
 * at most {@link MAX_EXTERNAL_DOCUMENTS}. A target the root (or a loaded
 * document) defines itself through an embedded `$id`, and the JSON Schema
 * meta-schemas, are never loaded. A target that cannot be loaded is recorded
 * in `failures` rather than thrown, so validation still runs and Ajv names the
 * unresolved reference.
 */
export async function loadExternalRefs(schema: unknown, rootUri: string, load: DocumentLoader): Promise<ExternalRefs> {
  // A draft-04 `id` reads as `$id` once normalised, like compileSchema sees it.
  const root = normaliseDraft(schema);
  const documents = new Map<string, unknown>();
  const failures: string[] = [];
  const rootId = root && typeof root === 'object' && typeof (root as Record<string, unknown>).$id === 'string'
    ? resolveUri((root as Record<string, unknown>).$id as string, rootUri) ?? rootUri
    : rootUri;
  const known = new Set<string>([withoutFragment(rootUri), rootId]);
  const queue: Array<{ doc: unknown; logical: string; physical: string }> = [
    { doc: root, logical: rootId, physical: rootUri },
  ];
  // F03-FR-24 — a custom dialect's meta-schema, loaded like a `$ref` target and
  // stored under the URI compileSchema looks it up by.
  let metaSchemaNotice: string | undefined;
  const metaUri = customMetaSchemaUri(root, rootUri);
  if (metaUri && !META_SCHEMA.test(metaUri)) {
    try {
      const meta = await load(metaUri);
      if (meta === undefined) { throw new Error('could not be loaded'); }
      documents.set(metaUri, meta);
      known.add(metaUri);
    } catch (e) {
      metaSchemaNotice = metaSchemaFallbackNotice(metaUri, e instanceof Error ? e.message : String(e));
    }
  }
  for (let next = queue.shift(); next; next = queue.shift()) {
    const found = scan(next.doc, next.logical, next.physical);
    found.ids.forEach(id => known.add(id));
    for (let i = 0; i < found.logical.length; i++) {
      const target = found.logical[i];
      if (known.has(target) || META_SCHEMA.test(target)) { continue; }
      known.add(target);
      if (documents.size >= MAX_EXTERNAL_DOCUMENTS) {
        failures.push(`${target}: not loaded — more than ${MAX_EXTERNAL_DOCUMENTS} referenced documents`);
        continue;
      }
      const located = found.physical[i];
      const candidates = located === target ? [target] : [located, target];
      let loaded: { doc: unknown; from: string } | undefined;
      let lastError = '';
      for (const candidate of candidates) {
        try {
          loaded = { doc: await load(candidate), from: candidate };
          break;
        } catch (e) {
          lastError = e instanceof Error ? e.message : String(e);
        }
      }
      if (!loaded || loaded.doc === undefined) {
        failures.push(`${target}: ${lastError || 'could not be loaded'}`);
        continue;
      }
      documents.set(target, loaded.doc);
      const doc = normaliseDraft(loaded.doc);
      const docId = doc && typeof doc === 'object' && typeof (doc as Record<string, unknown>).$id === 'string'
        ? resolveUri((doc as Record<string, unknown>).$id as string, target) ?? target
        : target;
      queue.push({ doc, logical: docId, physical: loaded.from });
    }
  }
  return metaSchemaNotice ? { documents, failures, metaSchemaNotice } : { documents, failures };
}

/**
 * The message for a schema that failed to compile, with the load failures that
 * most likely caused it appended — Ajv only says which reference it could not
 * resolve, not why.
 */
export function explainCompileError(message: string, failures: readonly string[]): string {
  if (!failures.length) { return message; }
  return `${message} (could not load: ${failures.slice(0, 3).join('; ')}${failures.length > 3 ? '; …' : ''})`;
}
