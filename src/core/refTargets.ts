// F14-FR-04 — where a `$ref` points, and resolving each target once. Pure and
// `vscode`-free: the editor's resolver (auth + cache) and the headless
// toolkit's (injected I/O) differ only in how they *load* a target, so the
// id computation and the per-run de-duplication live here once.
import * as path from 'path';
import type { DocResolver, ResolvedDoc } from './schemaBundler';

/** Whether `ref` names an `http(s)` document (case-sensitive, as everywhere). */
export function isRemoteUrl(ref: string): boolean {
  return ref.startsWith('http://') || ref.startsWith('https://');
}

/** The canonical id a `$ref`'s `uri` part resolves to against `base` (the
 *  referring document's absolute path or URL) — remote refs by themselves,
 *  relative refs resolved against a remote base as an absolute URL, and
 *  relative refs resolved against a local base as an absolute file path. */
export function computeTargetId(uri: string, base: string): string {
  if (isRemoteUrl(uri)) { return uri; }
  if (isRemoteUrl(base)) { return new URL(uri, base).toString(); }
  return path.resolve(path.dirname(base), uri);
}

/**
 * A resolver that loads each target through `load` at most once per run.
 * Keyed by the resolved target id, not by (uri, baseId) — several `$ref`s
 * commonly point at the same external document, and without this each
 * occurrence would re-read/re-fetch and re-parse it. The in-flight promise is
 * cached (not just the settled result), so concurrent refs to one target share
 * one load; a failed load is forgotten, so a transient failure does not poison
 * every other ref into that document for the rest of the run. The root
 * document's own refs (an empty `baseId`) resolve against `rootBase`.
 */
export function createRefResolver(
  rootBase: string,
  load: (id: string, uri: string) => Promise<ResolvedDoc>,
): DocResolver {
  const inFlight = new Map<string, Promise<ResolvedDoc>>();
  return (uri: string, baseId: string): Promise<ResolvedDoc> => {
    const id = computeTargetId(uri, baseId || rootBase);
    let pending = inFlight.get(id);
    if (!pending) {
      pending = load(id, uri);
      inFlight.set(id, pending);
      pending.catch(() => inFlight.delete(id));
    }
    return pending;
  };
}
