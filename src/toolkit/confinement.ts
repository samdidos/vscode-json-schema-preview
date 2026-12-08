// F33-FR-08/09/20/21/22 — confining the agent tool surface. Both front ends
// that run tools for a model — `jstk mcp` and the editor's language-model
// tools — admit only files inside their roots, compared as real paths so a
// symlink inside a root cannot reach a file outside it, and fetch nothing
// unless the server was started to. The arguments a model passes are not the
// user's own choice, so they get the containment document-supplied paths do
// (`core/pathSafety`).
import * as path from 'path';
import { realpathSync } from 'fs';
import { isInsideRoot } from '../core/pathSafety';
import type { ToolkitIO } from './io';

/** Which files a tool may read: those inside one of its roots. */
export interface ToolScope {
  /** Whether `absPath`, symlinks resolved, is inside a root (or is one). */
  admits(absPath: string): boolean;
  /** How a refusal names the roots, e.g. "the workspace". */
  label: string;
}

/**
 * `p` with every symlink resolved. A path that does not exist yet resolves its
 * nearest existing ancestor and keeps the rest, so a missing file inside a
 * root is admitted (and then fails to read) rather than refused.
 */
function realOrNearest(p: string, realpath: (p: string) => string): string {
  const missing: string[] = [];
  let current = path.resolve(p);
  for (;;) {
    try {
      return path.join(realpath(current), ...missing.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) { return path.resolve(p); }
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

/** A scope over `roots` (absolute directories), compared as real paths (F33-FR-20/22). */
export function createToolScope(
  roots: readonly string[],
  label: string,
  realpath: (p: string) => string = realpathSync.native,
): ToolScope {
  const realRoots = roots.map((r) => realOrNearest(r, realpath));
  return {
    label,
    admits: (absPath: string) => {
      const real = realOrNearest(absPath, realpath);
      return realRoots.some((root) => real === root || isInsideRoot(root, real));
    },
  };
}

/**
 * `io` confined to `scope`: a read outside it throws, a walk outside it lists
 * nothing (and a walk inside it lists only what the scope admits), and a fetch
 * throws `networkRefusal` unless `allowNetwork` (F33-FR-09/21), so a remote
 * `$ref` reports as unresolved.
 */
export function confineIo(
  io: ToolkitIO,
  scope: ToolScope,
  opts: { allowNetwork: boolean; networkRefusal: string },
): ToolkitIO {
  return {
    cwd: io.cwd,
    readFile: (absPath: string) => {
      if (!scope.admits(absPath)) {
        // EACCES: the file may exist; it is not this caller's to read (F17-FR-17 asks).
        throw Object.assign(new Error(`Refusing to read outside ${scope.label}: ${path.basename(absPath)}`), { code: 'EACCES' });
      }
      return io.readFile(absPath);
    },
    fetchText: (url: string) => (opts.allowNetwork ? io.fetchText(url) : Promise.reject(new Error(opts.networkRefusal))),
    walk: (dir: string) => (scope.admits(dir) ? io.walk(dir).filter((f) => scope.admits(f)) : []),
  };
}
