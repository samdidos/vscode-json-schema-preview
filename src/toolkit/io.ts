// F27-NFR-04 — the port every headless operation performs its effects through,
// and the result every one of them returns. Front ends supply the adapter: the
// `jstk` binary wires the real filesystem and `fetch`, the editor's
// language-model tools a workspace-confined reader that never fetches, and
// tests an in-memory map.

/** Injected side-effect surface, so the toolkit performs no I/O of its own. */
export interface ToolkitIO {
  /** Read a file as UTF-8; throws when it cannot be read. */
  readFile(absPath: string): string;
  /** Fetch a remote (`http(s)`) document as text. */
  fetchText(url: string): Promise<string>;
  /** List every file path (recursively) under a directory. */
  walk(dir: string): string[];
  /** Directory relative file arguments resolve against. */
  cwd: string;
}

/** What an operation produced: its report, its diagnostics, and its outcome. */
export interface CommandResult {
  stdout: string;
  stderr: string;
  code: number;
}

/** Outcome codes, shared by every operation and front end (F27-FR-10). */
export const EXIT = {
  ok: 0,
  finding: 1,
  unknown: 2,
  usage: 64,
  data: 65,
} as const;

export function out(stdout: string, code: number = EXIT.ok, stderr = ''): CommandResult {
  return { stdout, stderr, code };
}

export function err(stderr: string, code: number): CommandResult {
  return { stdout: '', stderr, code };
}

/** A machine-readable result: the payload plus the exit code it carries. */
export function jsonOut(payload: object, code: number): CommandResult {
  return out(`${JSON.stringify({ ...payload, exitCode: code }, null, 2)}\n`, code);
}
