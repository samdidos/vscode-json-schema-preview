import * as assert from 'assert';
import * as path from 'path';
import { localDependencies, dependencyChecker, createDebouncer, type Timers } from '../../core/watchDeps';

const ROOT = path.resolve('/ws');
const at = (rel: string): string => path.join(ROOT, rel);

/** A reader over an in-memory file map, counting reads. */
function reader(files: Record<string, unknown>) {
  const reads: string[] = [];
  return {
    reads,
    read: async (abs: string): Promise<unknown> => {
      reads.push(abs);
      if (!(abs in files)) { throw new Error(`ENOENT ${abs}`); }
      return files[abs];
    },
  };
}

/** Manual timers: nothing fires until `flush()`. */
function manualTimers() {
  let next = 0;
  const pending = new Map<number, { fn: () => void; ms: number }>();
  const timers: Timers = {
    set: (fn, ms) => { pending.set(++next, { fn, ms }); return next; },
    clear: handle => { pending.delete(handle as number); },
  };
  return {
    timers,
    pending,
    flush: () => { const due = [...pending.values()]; pending.clear(); due.forEach(t => t.fn()); },
  };
}

suite('watchDeps — local dependencies of a schema', () => {
  test('[F20-FR-10] follows local $refs transitively and includes the schema itself', async () => {
    const { read } = reader({
      [at('root.json')]: { properties: { a: { $ref: 'a.json' } } },
      [at('a.json')]: { properties: { b: { $ref: 'sub/b.json#/$defs/x' } } },
      [at('sub/b.json')]: { $defs: { x: { type: 'string' } } },
      [at('unrelated.json')]: { type: 'number' },
    });
    const deps = await localDependencies(at('root.json'), read);
    assert.deepStrictEqual([...deps].sort(), [at('a.json'), at('root.json'), at('sub/b.json')].sort());
  });

  test('[F20-FR-10] never fetches a remote target, and a missing local target adds nothing', async () => {
    const { read, reads } = reader({
      [at('root.json')]: { anyOf: [{ $ref: 'https://example.com/x.json' }, { $ref: 'missing.json' }] },
    });
    const deps = await localDependencies(at('root.json'), read);
    assert.deepStrictEqual([...deps], [at('root.json')]);
    assert.ok(reads.every(r => !r.startsWith('http')), 'no remote read');
  });

  test('[F20-FR-10] a schema that cannot be read depends on itself alone', async () => {
    const { read } = reader({});
    assert.deepStrictEqual([...await localDependencies(at('gone.json'), read)], [at('gone.json')]);
  });

  test('[F29-FR-15] the checker says yes for the changed file and its dependents, once per schema', async () => {
    const files = {
      [at('root.json')]: { $ref: 'shared.json' },
      [at('other.json')]: { type: 'string' },
      [at('shared.json')]: { type: 'object' },
    };
    const { read, reads } = reader(files);
    const check = dependencyChecker(at('shared.json'), read);
    assert.strictEqual(await check(at('shared.json')), true, 'the changed file itself');
    assert.strictEqual(await check(at('root.json')), true, 'a dependent');
    assert.strictEqual(await check(at('other.json')), false, 'an unrelated schema');
    const before = reads.length;
    assert.strictEqual(await check(at('root.json')), true);
    assert.strictEqual(reads.length, before, 'memoized');
  });
});

suite('watchDeps — keyed debouncer', () => {
  test('[F14-FR-13] a burst under one key runs once, with the values deduplicated', () => {
    const { timers, flush, pending } = manualTimers();
    const runs: Array<[string, string[]]> = [];
    const debouncer = createDebouncer<string>((key, values) => runs.push([key, values]), 250, timers);
    debouncer.push('k', 'a');
    debouncer.push('k', 'b');
    debouncer.push('k', 'a');
    assert.strictEqual(pending.size, 1, 'each push restarts the one timer');
    assert.strictEqual([...pending.values()][0].ms, 250);
    flush();
    assert.deepStrictEqual(runs, [['k', ['a', 'b']]]);
  });

  test('[F14-FR-13] keys are independent and dispose cancels what is pending', () => {
    const { timers, flush } = manualTimers();
    const runs: string[] = [];
    const debouncer = createDebouncer<number>(key => runs.push(key), 10, timers);
    debouncer.push('x', 1);
    debouncer.push('y', 2);
    flush();
    assert.deepStrictEqual(runs.sort(), ['x', 'y']);
    debouncer.push('z', 3);
    debouncer.dispose();
    flush();
    assert.deepStrictEqual(runs.sort(), ['x', 'y'], 'nothing runs after dispose');
  });

  test('[F14-FR-13] the default timers really fire after the delay', async () => {
    const runs: string[][] = [];
    const debouncer = createDebouncer<string>((_k, values) => runs.push(values), 5);
    debouncer.push('k', 'v');
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.deepStrictEqual(runs, [['v']]);
  });
});
