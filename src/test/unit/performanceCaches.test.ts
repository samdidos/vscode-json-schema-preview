import * as assert from 'assert';
import { resetAll, setConfig } from '../mocks/vscode';

const { isJsonSchemaFile } = require('../../editor/schemaDocuments');
const { compileSchemaCached, compileSchema, VALIDATOR_CACHE_SIZE } = require('../../core/ajvFactory');

/** A document stand-in that counts how often its text is read. */
function countingDoc(text: string, version: number | undefined, path = '/w/thing.json', languageId = 'json') {
  const doc = {
    reads: 0,
    version,
    languageId,
    uri: { path, fsPath: path },
    getText(): string { doc.reads++; return text; },
  };
  return doc;
}

const SCHEMA_TEXT = '{"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object"}';

suite('[S03-SR-19] schema detection parses a document once per version', () => {
  setup(() => resetAll());

  test('asking repeatedly about one version reads the document once', () => {
    const doc = countingDoc(SCHEMA_TEXT, 1);
    for (let i = 0; i < 5; i++) { assert.strictEqual(isJsonSchemaFile(doc), true); }
    assert.strictEqual(doc.reads, 1);
  });

  test('a new version is decided afresh', () => {
    const doc = countingDoc(SCHEMA_TEXT, 1);
    isJsonSchemaFile(doc);
    doc.version = 2;
    isJsonSchemaFile(doc);
    assert.strictEqual(doc.reads, 2);
  });

  test('a changed detection setting is decided afresh, with the new answer', () => {
    const doc = countingDoc('{"type":"object","properties":{"a":{}}}', 1);
    assert.strictEqual(isJsonSchemaFile(doc), true, 'auto detection accepts the shape');
    setConfig('jsonschema', 'schemaDetection', 'strict');
    assert.strictEqual(isJsonSchemaFile(doc), false, 'strict detection needs a declaration');
    assert.strictEqual(doc.reads, 2);
  });

  test('a changed language or path is decided afresh', () => {
    const doc = countingDoc('{"type":"object","properties":{"a":{}}}', 1, '/w/data.json');
    isJsonSchemaFile(doc);
    doc.languageId = 'jsonl';
    assert.strictEqual(isJsonSchemaFile(doc), false, 'jsonl is never a schema');
    doc.languageId = 'json';
    doc.uri = { path: '/w/data.schema.json', fsPath: '/w/data.schema.json' };
    assert.strictEqual(isJsonSchemaFile(doc), true);
    assert.strictEqual(doc.reads, 3);
  });

  test('a document without a numeric version is never cached', () => {
    const doc = countingDoc(SCHEMA_TEXT, undefined);
    isJsonSchemaFile(doc);
    isJsonSchemaFile(doc);
    assert.strictEqual(doc.reads, 2);
  });

  test('no document is not a schema', () => {
    assert.strictEqual(isJsonSchemaFile(undefined), false);
  });
});

suite('[S03-SR-20] validation reuses compiled validators, invisibly', () => {
  const opts = { allErrors: true, strict: false };
  const unique = (n: number) => ({ type: 'object', title: `schema ${n} ${Math.random()}` });

  test('identical input returns the validator compiled before', () => {
    const schema = unique(1);
    const first = compileSchemaCached(schema, opts);
    assert.strictEqual(compileSchemaCached(JSON.parse(JSON.stringify(schema)), { ...opts }), first,
      'equal content, not object identity, is what matters');
  });

  test('a reused validator still reports each run\'s own errors', () => {
    const schema = { type: 'object', required: ['a'], title: `reuse ${Math.random()}` };
    const validate = compileSchemaCached(schema, opts);
    assert.strictEqual(validate({}), false);
    assert.strictEqual(validate.errors.length, 1);
    assert.strictEqual(compileSchemaCached(schema, opts)({ a: 1 }), true);
  });

  test('a different schema, option, base URI or external document compiles anew', () => {
    const schema = unique(2);
    const base = compileSchemaCached(schema, opts);
    assert.notStrictEqual(compileSchemaCached({ ...schema, type: 'array' }, opts), base);
    assert.notStrictEqual(compileSchemaCached(schema, { ...opts, validateFormats: false }), base);
    assert.notStrictEqual(compileSchemaCached(schema, opts, { baseUri: 'file:///w/s.json' }), base);
    const withExternal = compileSchemaCached(schema, opts, { externals: new Map([['https://x.test/a.json', { type: 'string' }]]) });
    assert.notStrictEqual(withExternal, base);
    assert.notStrictEqual(
      compileSchemaCached(schema, opts, { externals: new Map([['https://x.test/a.json', { type: 'number' }]]) }),
      withExternal,
      'a changed external document must not reuse the old validator',
    );
  });

  test('external documents are keyed by content, not by insertion order', () => {
    const schema = unique(3);
    const a = { type: 'string' };
    const b = { type: 'number' };
    const first = compileSchemaCached(schema, opts, { externals: new Map([['https://x.test/a', a], ['https://x.test/b', b]]) });
    assert.strictEqual(compileSchemaCached(schema, opts, { externals: new Map([['https://x.test/b', b], ['https://x.test/a', a]]) }), first);
  });

  test('values JSON cannot tell apart never share a validator', () => {
    const title = `edge ${Math.random()}`;
    const infinite = compileSchemaCached({ title, const: Infinity }, opts);
    const nil = compileSchemaCached({ title, const: null }, opts);
    assert.notStrictEqual(infinite, nil);
    assert.strictEqual(nil(null), true);
    const date = compileSchemaCached({ title, const: new Date(0) }, opts);
    assert.notStrictEqual(date, compileSchemaCached({ title, const: new Date(0).toISOString() }, opts));
    assert.notStrictEqual(
      compileSchemaCached({ title, default: undefined }, opts),
      compileSchemaCached({ title, default: { '\u0000undefined': true } }, opts),
    );
  });

  test('a schema JSON cannot key is compiled every time, never cached', () => {
    const schema = { title: `fn ${Math.random()}`, default: () => 1 };
    assert.notStrictEqual(compileSchemaCached(schema, opts), compileSchemaCached(schema, opts));
  });

  test('a schema that fails to compile fails every time', () => {
    const broken = { type: 'object', properties: { a: { $ref: '#/nowhere' } }, title: `broken ${Math.random()}` };
    assert.throws(() => compileSchemaCached(broken, opts));
    assert.throws(() => compileSchemaCached(broken, opts));
  });

  test('the cache is bounded and evicts the least recently used', () => {
    const kept = unique(4);
    const evicted = unique(5);
    const keptFn = compileSchemaCached(kept, opts);
    const evictedFn = compileSchemaCached(evicted, opts);
    for (let i = 0; i < VALIDATOR_CACHE_SIZE - 1; i++) {
      compileSchemaCached(kept, opts); // keep `kept` most recently used
      compileSchemaCached(unique(100 + i), opts);
    }
    assert.strictEqual(compileSchemaCached(kept, opts), keptFn, 'a recently used validator survives');
    assert.notStrictEqual(compileSchemaCached(evicted, opts), evictedFn, 'the oldest is recompiled');
  });

  test('a cached validator answers exactly as a fresh compilation does', () => {
    const schema = { type: 'object', properties: { n: { type: 'integer', maximum: 3 } }, title: `same ${Math.random()}` };
    for (const value of [{ n: 1 }, { n: 4 }, { n: 'x' }, {}, []]) {
      const cached = compileSchemaCached(schema, opts);
      const fresh = compileSchema(schema, opts);
      assert.strictEqual(cached(value), fresh(value));
      assert.deepStrictEqual(cached.errors, fresh.errors);
    }
  });
});
