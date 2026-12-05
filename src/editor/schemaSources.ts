// F03-FR-19 / F20-NFR-02/03 / F29-NFR-02 / S04-SR-01 — how the editor reads a
// schema document: the remote policies its features choose between, and the
// one loader every feature uses for the documents a schema's `$ref`s name.
//
//   fetchWithStaleFallback  on demand: fetch with stored credentials; on a
//                           transient failure, the last cached copy (S04-SR-01)
//   readCacheOnly           automatic runs: the local cache, never the network
//   readCacheFirst          workspace scans: the cache, then the network unless
//                           the workspace is untrusted (F20-NFR-02/03)
//   refuseRemote            local-only features (F29-NFR-02)
//
// The headless toolkit has its own, simpler loader over injected I/O; this one
// adds credentials, the schema cache and workspace trust.
import { fileURLToPath } from 'url';
import { parseSchemaText } from '../core/schemaPointer';
import { languageForSchemaSource } from '../core/languages';
import { isInsideRoot, outsideRootMessage } from '../core/pathSafety';
import { isRemoteUrl } from '../core/refTargets';
import { classifyFetchFailure, shouldFallbackToCache } from '../core/reliability';
import { getRemoteFetchTimeoutMs } from './settings';
import type { DocumentLoader } from '../core/externalRefs';
import type { SchemaAuthManager } from './SchemaAuthManager';
import type { SchemaCache } from './SchemaCache';

/** Reads a remote schema's text, or throws why it cannot. */
export type RemoteReader = (url: string) => Promise<string>;

/** A fetched schema's text, and whether it is a stale cached copy. */
export interface FetchedText { text: string; stale: boolean }

/** Fetch with credentials; on a transient failure (5xx, network), fall back to
 *  the last cached copy if there is one (S04-SR-01/04). Auth and other 4xx
 *  failures are re-thrown, so the caller can prompt or report. */
export function fetchWithStaleFallback(auth: SchemaAuthManager, cache?: SchemaCache): (url: string) => Promise<FetchedText> {
  return async (url: string) => {
    try {
      return { text: await auth.fetchText(url, getRemoteFetchTimeoutMs()), stale: false };
    } catch (e) {
      const cached = shouldFallbackToCache(classifyFetchFailure(e)) ? cache?.readCached(url) : undefined;
      if (cached !== undefined) { return { text: cached, stale: true }; }
      throw e;
    }
  };
}

/** The local cache only; never the network (F03-FR-17). */
export function readCacheOnly(cache?: SchemaCache): RemoteReader {
  return async (url: string) => {
    const cached = cache?.readCached(url);
    if (cached === undefined) { throw new Error('not in the local cache'); }
    return cached;
  };
}

/** The cache first, then the network — unless the workspace is untrusted, when
 *  an uncached schema is refused with `untrustedMessage` (F20-NFR-02/03). */
export function readCacheFirst(
  auth: SchemaAuthManager,
  cache: SchemaCache,
  untrusted: boolean,
  untrustedMessage = 'not cached, and the workspace is untrusted (no network access)',
): RemoteReader {
  return async (url: string) => {
    const cached = cache.readCached(url);
    if (cached !== undefined) { return cached; }
    if (untrusted) { throw new Error(untrustedMessage); }
    return auth.fetchText(url, getRemoteFetchTimeoutMs());
  };
}

/** Refuses every remote read with `message` (F29-NFR-02). */
export function refuseRemote(message: string): RemoteReader {
  return async () => { throw new Error(message); };
}

/**
 * Parses a schema document by its own source format (F03-FR-14): YAML when the
 * source path/URL ends in `.yaml`/`.yml`, otherwise JSON/JSONC. Throws a
 * descriptive error when the text does not parse, so a caller can surface the
 * cause (F03-FR-11) instead of receiving a silent `undefined`.
 */
export function parseSchemaStrict(text: string, source: string): unknown {
  const languageId = languageForSchemaSource(source);
  const parsed = parseSchemaText(text, languageId);
  if (parsed === undefined) {
    throw new Error(`schema is not valid ${languageId === 'yaml' ? 'YAML' : 'JSON'}`);
  }
  return parsed;
}

/** Parses by source format; `undefined` when the text does not parse. */
export function parseSchemaLenient(text: string, source: string): unknown {
  return parseSchemaText(text, languageForSchemaSource(source));
}

export interface RefLoaderOptions {
  /** How an `http(s)` target is read. */
  remote: RemoteReader;
  /** How a `file:` target is read. */
  readLocal: (file: string) => Promise<string>;
  /** When set, a `file:` target outside this directory is refused (F29-FR-14). */
  confineTo?: string;
  /** How text becomes a document (default: lenient). */
  parse?: (text: string, source: string) => unknown;
  /** The error for a target that is neither `file:` nor `http(s)`. */
  unsupportedMessage?: string;
}

/** F03-FR-19 — the loader for a schema's external `$ref` targets. */
export function createRefLoader(options: RefLoaderOptions): DocumentLoader {
  const parse = options.parse ?? parseSchemaLenient;
  return async (uri: string) => {
    if (uri.startsWith('file:')) {
      const file = fileURLToPath(uri);
      if (options.confineTo !== undefined && !isInsideRoot(options.confineTo, file)) {
        throw new Error(outsideRootMessage(file));
      }
      return parse(await options.readLocal(file), file);
    }
    if (!isRemoteUrl(uri)) { throw new Error(options.unsupportedMessage ?? 'unsupported reference scheme'); }
    return parse(await options.remote(uri), uri);
  };
}
