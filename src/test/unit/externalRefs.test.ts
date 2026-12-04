import * as assert from 'assert';

const { loadExternalRefs, explainCompileError, fileUri, MAX_EXTERNAL_DOCUMENTS } = require('../../core/externalRefs');

function loaderFrom(docs: Record<string, unknown>, calls: string[] = []) {
  return async (uri: string) => {
    calls.push(uri);
    if (!(uri in docs)) { throw new Error(`ENOENT ${uri}`); }
    return docs[uri];
  };
}

suite('[F03-FR-19] loadExternalRefs()', () => {
  test('loads relative references against the root location, transitively, each once', async () => {
    const calls: string[] = [];
    const result = await loadExternalRefs(
      { properties: { a: { $ref: 'a.json' }, b: { $ref: './sub/b.json#/x' }, again: { $ref: 'a.json#/y' } } },
      'file:///s/root.json',
      loaderFrom({
        'file:///s/a.json': { type: 'string' },
        'file:///s/sub/b.json': { x: { $ref: '../a.json' }, y: { $ref: 'c.json' } },
        'file:///s/sub/c.json': { type: 'integer' },
      }, calls),
    );
    assert.deepStrictEqual([...result.documents.keys()].sort(), ['file:///s/a.json', 'file:///s/sub/b.json', 'file:///s/sub/c.json']);
    assert.strictEqual(calls.filter(c => c === 'file:///s/a.json').length, 1);
    assert.deepStrictEqual(result.failures, []);
  });

  test('a root with a public $id reads the sibling file first and registers it under the $id URI', async () => {
    const calls: string[] = [];
    const result = await loadExternalRefs(
      { $id: 'https://example.com/s/a.json', $ref: 'b.json' },
      'file:///local/a.json',
      loaderFrom({ 'file:///local/b.json': { type: 'integer' } }, calls),
    );
    assert.deepStrictEqual(calls, ['file:///local/b.json']);
    assert.ok(result.documents.has('https://example.com/s/b.json'));
  });

  test('falls back to the $id location when the sibling file is missing', async () => {
    const result = await loadExternalRefs(
      { $id: 'https://example.com/s/a.json', $ref: 'b.json' },
      'file:///local/a.json',
      loaderFrom({ 'https://example.com/s/b.json': { type: 'integer' } }),
    );
    assert.ok(result.documents.has('https://example.com/s/b.json'));
  });

  test('never loads meta-schemas, embedded $id targets, local fragments, or refs inside instance data', async () => {
    const calls: string[] = [];
    await loadExternalRefs({
      $ref: 'http://json-schema.org/draft-07/schema#',
      $defs: { inner: { $id: 'inner.json', type: 'string' } },
      properties: { a: { $ref: 'inner.json' }, b: { $ref: '#/$defs/inner' } },
      examples: [{ $ref: 'data.json' }],
    }, 'file:///s/root.json', loaderFrom({}, calls));
    assert.deepStrictEqual(calls, []);
  });

  test('records failures without throwing, and explains a compile error with them', async () => {
    const result = await loadExternalRefs({ $ref: 'gone.json' }, 'file:///s/root.json', loaderFrom({}));
    assert.strictEqual(result.documents.size, 0);
    assert.match(result.failures[0], /file:\/\/\/s\/gone\.json: ENOENT/);
    assert.match(explainCompileError("can't resolve reference gone.json", result.failures), /could not load: file:\/\/\/s\/gone\.json/);
    assert.strictEqual(explainCompileError('boom', []), 'boom');
  });

  test('stops after the document cap', async () => {
    const docs: Record<string, unknown> = {};
    for (let i = 0; i < MAX_EXTERNAL_DOCUMENTS + 5; i++) { docs[`file:///s/${i}.json`] = { $ref: `${i + 1}.json` }; }
    const result = await loadExternalRefs({ $ref: '0.json' }, 'file:///s/root.json', loaderFrom(docs));
    assert.strictEqual(result.documents.size, MAX_EXTERNAL_DOCUMENTS);
    assert.ok(result.failures.some((f: string) => /more than/.test(f)));
  });

  test('normalises a draft-04 `id` before resolving against it', async () => {
    const calls: string[] = [];
    await loadExternalRefs(
      { $schema: 'http://json-schema.org/draft-04/schema#', id: 'https://x/a.json', $ref: 'b.json' },
      'https://x/a.json',
      loaderFrom({ 'https://x/b.json': {} }, calls),
    );
    assert.deepStrictEqual(calls, ['https://x/b.json']);
  });

  test('fileUri builds a file: URI from an absolute path', () => {
    assert.match(fileUri('/tmp/a b.json'), /^file:\/\/\/.*a%20b\.json$/);
  });
});
