// F14-FR-04 — the editor's `$ref` resolver, shared by bundling (F14), type
// generation (F18) and the ref graph (F24): relative refs read from disk,
// remote refs prefer the local cache, then fetch with stored credentials.
import type * as vscode from 'vscode';
import { readRegularFileSync } from './localRead';
import type { DocResolver, ResolvedDoc } from '../core/schemaBundler';
import { parseSchemaText } from '../core/schemaPointer';
import { languageForSchemaSource } from '../core/languages';
import type { SchemaAuthManager } from './SchemaAuthManager';
import type { SchemaCache } from './SchemaCache';
import { getRemoteFetchTimeoutMs } from './settings';
import { createRefResolver, isRemoteUrl } from '../core/refTargets';

/** Wrap a resolver so each fetched document reports progress and honours
 *  cancellation. */
export function trackProgress(
  resolve: DocResolver,
  progress: vscode.Progress<{ message?: string }>,
  token: vscode.CancellationToken,
): DocResolver {
  return async (uri, baseId) => {
    if (token.isCancellationRequested) {
      const e = new Error('Canceled'); e.name = 'Canceled'; throw e;
    }
    progress.report({ message: uri });
    return resolve(uri, baseId);
  };
}

/**
 * Build the document resolver: relative refs read from disk, remote refs prefer
 * the local cache then fetch with auth (F14-FR-04). `baseId` is the referring
 * document's absolute path or URL; the returned `id` canonicalises the target.
 * `keyHint` is deliberately left unset — schemaBundler's own `deriveKey` derives
 * it from the resolved schema's `$id` first, falling back to the ref/filename
 * (F14-FR-05); setting a filename-only hint here would always take priority
 * over `deriveKey` and so silently defeat the `$id` preference.
 */
export function makeResolver(auth: SchemaAuthManager, cache: SchemaCache, rootFsPath: string): DocResolver {
  return createRefResolver(rootFsPath, async (id: string, uri: string): Promise<ResolvedDoc> => {
    if (isRemoteUrl(id)) {
      const cached = cache.readCached(id);
      const text = cached ?? await auth.fetchText(id, getRemoteFetchTimeoutMs());
      return { id, schema: parseSchemaText(text, languageForSchemaSource(id)) ?? {} };
    }
    let text: string;
    try {
      text = readRegularFileSync(id).text; // S01-SR-12 — the path is document content
    } catch (e) {
      const why = (e as NodeJS.ErrnoException).code === 'ENOENT' ? '' : `: ${(e as Error).message}`;
      throw new Error(`Cannot resolve $ref "${uri}" (looked for ${id})${why}.`);
    }
    return { id, schema: parseSchemaText(text, languageForSchemaSource(id)) ?? {} };
  });
}
