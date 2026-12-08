// F15-FR-14 — the editor's two sides of a deep diff: how each side's external
// `$ref`s resolve. The current schema reads its references from disk; a Git
// HEAD baseline reads them at HEAD, so an edit to a referenced file is a
// change rather than being compared against itself.
import * as vscode from 'vscode';
import { readRegularFile } from './localRead';
import type { DocResolver } from '../core/schemaBundler';
import { createRefResolver, isRemoteUrl } from '../core/refTargets';
import { parseSchemaText } from '../core/schemaPointer';
import { languageForSchemaSource } from '../core/languages';

/** The slice of the built-in git extension's repository API used here. */
export interface GitRepository {
  show(ref: string, path: string): Promise<string>;
}

/** The repository holding `uri`, via the built-in git extension (F15-FR-03), or undefined. */
export async function gitRepository(uri: vscode.Uri): Promise<GitRepository | undefined> {
  try {
    const gitExt = vscode.extensions.getExtension('vscode.git');
    if (!gitExt) { return undefined; }
    if (!gitExt.isActive) { await gitExt.activate(); }
    const api = gitExt.exports?.getAPI?.(1);
    return api?.getRepository?.(uri) ?? undefined;
  } catch {
    return undefined;
  }
}

/** How a remote reference's text is obtained: the cache and stored credentials, or the cache alone. */
export type RemoteText = (url: string) => Promise<string>;

/** A resolver whose local targets come from `readLocal` and remote ones from `remote`. */
export function sideResolver(rootId: string, readLocal: (absPath: string) => Promise<string>, remote: RemoteText): DocResolver {
  return createRefResolver(rootId, async (id, uri) => {
    let text: string;
    try {
      text = isRemoteUrl(id) ? await remote(id) : await readLocal(id);
    } catch (e) {
      throw new Error(`Cannot resolve $ref "${uri}" (${id}): ${(e as Error).message}`);
    }
    return { id, schema: parseSchemaText(text, languageForSchemaSource(id)) ?? {} };
  });
}

/** Local targets read from disk — only regular files, the path being document content (S01-SR-12). */
export const readFromDisk = (absPath: string): Promise<string> => readRegularFile(absPath);

/** Local targets read at Git HEAD. */
export const readAtHead = (repo: GitRepository) => (absPath: string): Promise<string> => repo.show('HEAD', absPath);
