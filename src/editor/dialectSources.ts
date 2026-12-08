// F17-FR-22 / F34-FR-14 — custom meta-schemas read for the editor's typing
// path: schema detection and lint ask on every edit, so this never touches the
// network. A local meta-schema is read from disk (re-read when it changes); a
// remote one is served only from the schema cache (F08), which validation
// fills when it loads the meta-schema through the F03-FR-19 loader.
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { parseSchemaText } from '../core/schemaPointer';
import { languageForSchemaSource, isYaml } from '../core/languages';
import { readRegularFileSync } from './localRead';
import { looksLikeMetaSchema, declaredKeywords, needsMetaSchema, knownDialect } from '../core/dialects';

type CachedReader = (url: string) => string | undefined;

let readCached: CachedReader = () => undefined;

/** Serve remote meta-schemas from the schema cache (set once on activation). */
export function useCacheForDialects(cache: { readCached: CachedReader }): void {
  readCached = url => cache.readCached(url);
  remoteMemo.clear();
}

const localMemo = new Map<string, { mtimeMs: number; doc: unknown }>();
const remoteMemo = new Map<string, { at: number; doc: unknown }>();
/** How long a remote meta-schema found missing from the cache stays missing. */
const REMOTE_MISS_TTL_MS = 10_000;

function isUrl(ref: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(ref) && !/^[a-z]:[\\/]/i.test(ref);
}

/** Absolute URL or filesystem path of `ref`, read from the document at `docPath`. */
function locate(ref: string, docPath: string): string {
  const bare = ref.replace(/#.*$/, '');
  if (bare.startsWith('file:')) { return fileURLToPath(bare); }
  if (isUrl(bare)) { return bare; }
  return path.resolve(path.dirname(docPath), bare);
}

/** The meta-schema document at `ref` (relative to `docPath`), from disk or cache only. */
export function readMetaSchema(ref: string, docPath: string): unknown {
  const where = locate(ref, docPath);
  if (/^https?:/i.test(where)) {
    // Parsed once per session; a miss is retried after a while, since
    // validation may fill the cache meanwhile.
    const hit = remoteMemo.get(where);
    if (hit && (hit.doc !== undefined || Date.now() - hit.at < REMOTE_MISS_TTL_MS)) { return hit.doc; }
    let doc: unknown;
    try {
      const text = readCached(where);
      doc = text === undefined ? undefined : parseSchemaText(text, languageForSchemaSource(where));
    } catch {
      doc = undefined; // detection and lint never fail on an unreadable cache
    }
    remoteMemo.set(where, { at: Date.now(), doc });
    return doc;
  }
  if (isUrl(where)) { return undefined; }
  // S01-SR-12 — the path is document content: only a regular file under the
  // cap is read, opened without blocking, through one descriptor (so the file
  // whose modification time is checked is the file read).
  try {
    const hit = localMemo.get(where);
    if (hit && hit.mtimeMs === fs.statSync(where).mtimeMs) { return hit.doc; }
    const { text, mtimeMs } = readRegularFileSync(where);
    const doc = parseSchemaText(text, languageForSchemaSource(where));
    localMemo.set(where, { mtimeMs, doc });
    return doc;
  } catch {
    return undefined;
  }
}

/** F34-FR-14 — whether a `$schema` value names a meta-schema: a known dialect, or one that reads as one. */
export function isMetaSchemaTarget(ref: string, docPath: string): boolean {
  if (knownDialect(ref)) { return true; }
  return needsMetaSchema(ref) && looksLikeMetaSchema(readMetaSchema(ref, docPath));
}

/** The document's top-level `$schema` string, if it has one. */
function declaredDialect(text: string, languageId: string): string | undefined {
  if (isYaml(languageId)) {
    const match = /^\$schema:(.+)$/m.exec(text);
    return match ? match[1].trim().replace(/^["']|["']$/g, '') : undefined;
  }
  const parsed = parseSchemaText(text, languageId);
  const value = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>).$schema : undefined;
  return typeof value === 'string' ? value : undefined;
}

/**
 * F17-FR-22 — the keywords the document's custom meta-schema declares (and the
 * meta-schemas it extends, when available locally or cached), or undefined
 * when it names no custom dialect or the meta-schema is not available.
 */
export function dialectKeywords(text: string, languageId: string, docPath: string): ReadonlySet<string> | undefined {
  const dialect = declaredDialect(text, languageId);
  if (!dialect || !needsMetaSchema(dialect)) { return undefined; }
  const meta = readMetaSchema(dialect, docPath);
  if (meta === undefined) { return undefined; }
  return declaredKeywords(isUrl(dialect) ? dialect.replace(/#.*$/, '') : pathToFileURL(locate(dialect, docPath)).href, meta,
    target => readMetaSchema(target, docPath));
}
