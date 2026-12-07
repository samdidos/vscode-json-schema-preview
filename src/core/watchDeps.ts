// #246 — the pure half of the watch modes (F14-FR-13, F20-FR-10, F29-FR-15):
// which local files a schema depends on, and a keyed debouncer. VS Code-free:
// the editor supplies the file reader and the save events.

import { fileURLToPath } from 'url';
import { loadExternalRefs, fileUri } from './externalRefs';

/** Reads and parses the schema at an absolute filesystem path; throws when it cannot. */
export type SchemaReader = (absPath: string) => Promise<unknown>;

/**
 * Absolute paths of every local document `schemaPath` depends on through
 * external `$ref`s, transitively, the schema itself included. Remote targets
 * are never fetched and contribute nothing — a save can only touch a local
 * file. A schema that cannot be read depends on itself alone.
 */
export async function localDependencies(schemaPath: string, read: SchemaReader): Promise<Set<string>> {
  const deps = new Set<string>([schemaPath]);
  let schema: unknown;
  try {
    schema = await read(schemaPath);
  } catch {
    return deps;
  }
  await loadExternalRefs(schema, fileUri(schemaPath), async uri => {
    if (!uri.startsWith('file:')) { throw new Error('remote reference — not watched'); }
    const file = fileURLToPath(uri);
    const doc = await read(file);
    deps.add(file);
    return doc;
  });
  return deps;
}

/**
 * Memoizing dependency check for one save event: does the schema at
 * `schemaPath` depend on `changed`? Each schema's graph is computed once.
 */
export function dependencyChecker(changed: string, read: SchemaReader): (schemaPath: string) => Promise<boolean> {
  const memo = new Map<string, Promise<boolean>>();
  return schemaPath => {
    let pending = memo.get(schemaPath);
    if (!pending) {
      pending = schemaPath === changed
        ? Promise.resolve(true)
        : localDependencies(schemaPath, read).then(deps => deps.has(changed));
      memo.set(schemaPath, pending);
    }
    return pending;
  };
}

/** Timer functions, injectable so tests need no real clock. */
export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const REAL_TIMERS: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** Quiet period before a watch mode reacts to a burst of saves. */
export const WATCH_DEBOUNCE_MS = 500;

export interface Debouncer<T> {
  /** Queue `value` under `key`; the action runs once the key has been quiet for the delay. */
  push(key: string, value: T): void;
  /** Cancel everything pending. */
  dispose(): void;
}

/**
 * A keyed debouncer: values pushed under one key within the delay are
 * collected (deduplicated) and handed to `run` together, once.
 */
export function createDebouncer<T>(
  run: (key: string, values: T[]) => void,
  delayMs = WATCH_DEBOUNCE_MS,
  timers: Timers = REAL_TIMERS,
): Debouncer<T> {
  const pending = new Map<string, { handle: unknown; values: Set<T> }>();
  return {
    push(key, value) {
      const entry = pending.get(key);
      if (entry) { timers.clear(entry.handle); }
      const values = entry?.values ?? new Set<T>();
      values.add(value);
      const handle = timers.set(() => {
        pending.delete(key);
        run(key, [...values]);
      }, delayMs);
      pending.set(key, { handle, values });
    },
    dispose() {
      for (const entry of pending.values()) { timers.clear(entry.handle); }
      pending.clear();
    },
  };
}
