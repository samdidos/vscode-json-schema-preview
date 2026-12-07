// F15-FR-14/15, F26-FR-13 — deep schema diff. Each side's external `$ref`
// targets are resolved through F14's bundler *before* the comparison, so the
// pure comparator (F15-NFR-02, F26-NFR-02) still reads no file and makes no
// request, and a change inside a referenced document is classified the way a
// change behind a local `$ref` already is (F15-FR-12). A reference that cannot
// be resolved is kept as written and reported as unclassified, never as
// unchanged. VS Code-free: the caller supplies each side's resolver.

import { bundleSchema, type DocResolver } from './schemaBundler';
import { diffSchemas, type DiffEntry } from './schemaDiff';
import { isObject } from './schemaPointer';

/** One side of a deep comparison: the schema and how its references resolve. */
export interface DeepSide {
  schema: unknown;
  /** Resolves this side's external references (F14-FR-04): disk, cache, network, or a git revision. */
  resolve: DocResolver;
  /** The schema's own id (absolute path or URL), as `resolve` spells ids. */
  rootId: string;
}

interface Unresolved {
  /** JSON Pointer to the `$ref` keyword in the resolved schema. */
  path: string;
  ref: string;
  reason: string;
}

interface ResolvedSide {
  schema: unknown;
  unresolved: Unresolved[];
  /** Embedded `$defs` key → the document it came from. */
  origins: Map<string, string>;
}

const MARK = '\u0000unresolved-ref';
const ORIGIN = /^(?:([\s\S]*?) — )?Bundled from (.+)$/;
const escape = (segment: string): string => segment.replace(/~/g, '~0').replace(/\//g, '~1');

/**
 * Resolve every external `$ref` of `schema` into its `$defs` (F14-FR-05), keeping
 * the unresolvable ones as written and listing them. Throws only when the
 * bundler aborts (the F14-NFR-01 document cap).
 */
async function resolveSide(side: DeepSide): Promise<ResolvedSide> {
  const ownDefs = new Set(isObject(side.schema) && isObject(side.schema.$defs) ? Object.keys(side.schema.$defs) : []);
  const tolerant: DocResolver = async (uri, baseId) => {
    try {
      return await side.resolve(uri, baseId);
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      return { id: `${MARK}:${baseId}\n${uri}`, schema: { [MARK]: { uri, reason } }, keyHint: 'unresolved' };
    }
  };
  const { schema } = await bundleSchema(side.schema, tolerant, { rootId: side.rootId });
  const unresolved: Unresolved[] = [];
  const origins = new Map<string, string>();
  if (!isObject(schema) || !isObject(schema.$defs)) { return { schema, unresolved, origins }; }

  const defs = schema.$defs;
  const markers = new Map<string, { uri: string; reason: string }>();
  for (const [key, value] of Object.entries(defs)) {
    if (ownDefs.has(key) || !isObject(value)) { continue; }
    if (isObject(value[MARK])) {
      markers.set(key, value[MARK] as { uri: string; reason: string });
      delete defs[key];
      continue;
    }
    // The origin comment (F14-FR-10) differs with where each side's root lives;
    // it is recorded here and kept out of the comparison.
    const match = typeof value.$comment === 'string' ? ORIGIN.exec(value.$comment) : null;
    if (match) {
      origins.set(key, match[2]);
      if (match[1]) { value.$comment = match[1]; } else { delete value.$comment; }
    }
  }
  if (!Object.keys(defs).length && !ownDefs.size) { delete schema.$defs; }

  if (markers.size) {
    const restore = (node: unknown, pointer: string): void => {
      if (Array.isArray(node)) { node.forEach((n, i) => restore(n, `${pointer}/${i}`)); return; }
      if (!isObject(node)) { return; }
      for (const [key, value] of Object.entries(node)) {
        if (key === '$ref' && typeof value === 'string' && value.startsWith('#/$defs/')) {
          const rest = value.slice('#/$defs/'.length);
          const slash = rest.indexOf('/');
          const marker = markers.get(decodeURIComponent(slash < 0 ? rest : rest.slice(0, slash)));
          if (marker) {
            const fragment = slash < 0 ? '' : rest.slice(slash);
            const original = fragment ? `${marker.uri}#${fragment}` : marker.uri;
            node.$ref = original;
            unresolved.push({ path: `${pointer}/$ref`, ref: original, reason: marker.reason });
          }
        } else {
          restore(value, `${pointer}/${escape(key)}`);
        }
      }
    };
    restore(schema, '');
  }
  return { schema, unresolved, origins };
}

/**
 * Compare two schemas with their external references resolved (F15-FR-14).
 * Entries inside an embedded document name the document they came from; each
 * reference that could not be resolved on either side is an unclassified entry
 * naming it (F15-FR-15).
 */
export async function deepDiffSchemas(oldSide: DeepSide, newSide: DeepSide): Promise<DiffEntry[]> {
  const [before, after] = await Promise.all([resolveSide(oldSide), resolveSide(newSide)]);
  const entries = diffSchemas(before.schema, after.schema).map(entry => {
    const key = /^\/\$defs\/([^/]+)/.exec(entry.path)?.[1]?.replace(/~1/g, '/').replace(/~0/g, '~');
    const origin = key === undefined ? undefined : after.origins.get(key) ?? before.origins.get(key);
    return origin ? { ...entry, change: `${entry.change} (in ${origin})` } : entry;
  });
  const seen = new Set<string>();
  for (const [side, list] of [['old', before.unresolved], ['new', after.unresolved]] as const) {
    for (const u of list) {
      const key = `${side}|${u.path}|${u.ref}`;
      if (seen.has(key)) { continue; }
      seen.add(key);
      entries.push({
        path: u.path,
        kind: 'unclassified',
        change: `$ref "${u.ref}" could not be resolved in the ${side} schema, so its target was not compared: ${u.reason}`,
        ...(side === 'old' ? { oldValue: u.ref } : { newValue: u.ref }),
      });
    }
  }
  return entries;
}
