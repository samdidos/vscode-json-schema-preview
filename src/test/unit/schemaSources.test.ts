import * as assert from 'assert';
import { resetAll } from '../mocks/vscode';

const {
  createRefLoader, fetchWithStaleFallback, readCacheOnly, readCacheFirst, refuseRemote,
  parseSchemaStrict, parseSchemaLenient,
} = require('../../editor/schemaSources');

/** Auth stand-in: answers from `pages`, or throws the given error. */
function auth(pages: Record<string, string>, failure?: Error & { status?: number }) {
  const calls: string[] = [];
  return {
    calls,
    async fetchText(url: string): Promise<string> {
      calls.push(url);
      if (failure) { throw failure; }
      if (!(url in pages)) { throw Object.assign(new Error(`HTTP 404 ${url}`), { status: 404 }); }
      return pages[url];
    },
  };
}

const cache = (entries: Record<string, string>) => ({ readCached: (url: string) => entries[url] });
const networkDown = () => Object.assign(new Error('getaddrinfo ENOTFOUND x.test'), { code: 'ENOTFOUND' });

suite('[F03-FR-19] createRefLoader — one loader for every editor feature', () => {
  setup(() => resetAll());

  test('a file: target is read locally and parsed by its own format', async () => {
    const reads: string[] = [];
    const load = createRefLoader({
      remote: refuseRemote('no'),
      readLocal: async (file: string) => { reads.push(file); return 'type: string\n'; },
    });
    assert.deepStrictEqual(await load('file:///w/s.yaml'), { type: 'string' });
    assert.deepStrictEqual(reads, ['/w/s.yaml']);
  });

  test('an http(s) target goes through the remote policy', async () => {
    const load = createRefLoader({ remote: async () => '{"type":"number"}', readLocal: async () => '' });
    assert.deepStrictEqual(await load('https://x.test/s.json'), { type: 'number' });
  });

  test('any other scheme is refused, with the configured message', async () => {
    const plain = createRefLoader({ remote: refuseRemote('no'), readLocal: async () => '' });
    await assert.rejects(() => plain('urn:x:y'), /unsupported reference scheme/);
    const custom = createRefLoader({ remote: refuseRemote('no'), readLocal: async () => '', unsupportedMessage: 'local only' });
    await assert.rejects(() => custom('urn:x:y'), /local only/);
  });

  test('[F29-FR-14] a confined loader refuses a file outside its root, before reading it', async () => {
    let read = false;
    const load = createRefLoader({
      remote: refuseRemote('no'), confineTo: '/w',
      readLocal: async () => { read = true; return '{}'; },
    });
    await assert.rejects(() => load('file:///etc/passwd'), /outside the workspace/);
    assert.strictEqual(read, false);
    assert.deepStrictEqual(await load('file:///w/a.json'), {});
  });

  test('strict parsing names the format that failed; lenient parsing yields undefined', () => {
    assert.throws(() => parseSchemaStrict('{', 'a.json'), /not valid JSON/);
    assert.throws(() => parseSchemaStrict('a: [', 'a.yaml'), /not valid YAML/);
    assert.strictEqual(parseSchemaLenient('{', 'a.json'), undefined);
  });
});

suite('[S04-SR-01] fetchWithStaleFallback — the on-demand policy', () => {
  setup(() => resetAll());

  test('a successful fetch is fresh', async () => {
    const read = fetchWithStaleFallback(auth({ 'https://x.test/s': 'live' }), cache({ 'https://x.test/s': 'old' }));
    assert.deepStrictEqual(await read('https://x.test/s'), { text: 'live', stale: false });
  });

  test('a transient failure falls back to the cached copy, marked stale', async () => {
    const read = fetchWithStaleFallback(auth({}, networkDown()), cache({ 'https://x.test/s': 'old' }));
    assert.deepStrictEqual(await read('https://x.test/s'), { text: 'old', stale: true });
  });

  test('an auth failure is never masked by the cache', async () => {
    const denied = Object.assign(new Error('HTTP 401'), { status: 401 });
    const read = fetchWithStaleFallback(auth({}, denied), cache({ 'https://x.test/s': 'old' }));
    await assert.rejects(() => read('https://x.test/s'), /401/);
  });

  test('without a cached copy the failure propagates', async () => {
    await assert.rejects(() => fetchWithStaleFallback(auth({}, networkDown()))('https://x.test/s'), /ENOTFOUND/);
  });
});

suite('[F03-FR-17][F20-NFR-03] cache policies', () => {
  setup(() => resetAll());

  test('cache-only never fetches', async () => {
    assert.strictEqual(await readCacheOnly(cache({ 'https://x.test/s': 'c' }))('https://x.test/s'), 'c');
    await assert.rejects(() => readCacheOnly(cache({}))('https://x.test/s'), /not in the local cache/);
    await assert.rejects(() => readCacheOnly(undefined)('https://x.test/s'), /not in the local cache/);
  });

  test('cache-first prefers the cache, then fetches', async () => {
    const remote = auth({ 'https://x.test/s': 'live' });
    assert.strictEqual(await readCacheFirst(remote, cache({ 'https://x.test/s': 'c' }), false)('https://x.test/s'), 'c');
    assert.deepStrictEqual(remote.calls, []);
    assert.strictEqual(await readCacheFirst(remote, cache({}), false)('https://x.test/s'), 'live');
  });

  test('cache-first in an untrusted workspace refuses an uncached schema without fetching', async () => {
    const remote = auth({ 'https://x.test/s': 'live' });
    await assert.rejects(() => readCacheFirst(remote, cache({}), true)('https://x.test/s'), /untrusted/);
    await assert.rejects(() => readCacheFirst(remote, cache({}), true, 'custom refusal')('https://x.test/s'), /custom refusal/);
    assert.deepStrictEqual(remote.calls, []);
  });
});
