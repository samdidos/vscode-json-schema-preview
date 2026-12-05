// The one filesystem walk every Node front end shares (F27-FR-15): the `jstk`
// binary and the editor's language-model tools list a directory the same way,
// so they cannot disagree about which trees are skipped.
import { readdirSync } from 'fs';
import { join } from 'path';

/** Dependency, build and VCS trees a scan never descends into. */
export const SKIPPED_DIRECTORIES: ReadonlySet<string> = new Set([
  'node_modules', '.git', 'dist', 'out', '.vscode-test', 'coverage',
]);

/** Recursively list the files under `dir`, skipping {@link SKIPPED_DIRECTORIES}. */
export function walkFiles(dir: string): string[] {
  const files: string[] = [];
  const visit = (current: string): void => {
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return; // unreadable directory — skip rather than abort the scan
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name)) { visit(join(current, entry.name)); }
      } else if (entry.isFile()) {
        files.push(join(current, entry.name));
      }
    }
  };
  visit(dir);
  return files;
}
