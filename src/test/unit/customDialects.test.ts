import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import * as vscode from '../mocks/vscode';
import {
  standardDraftOf, knownDialect, needsMetaSchema, metaSchemaDraft, looksLikeMetaSchema,
  declaredKeywords, metaSchemaFallbackNotice,
} from '../../core/dialects';
import { draftOf, compileSchema, customMetaSchemaUri } from '../../core/ajvFactory';
import { loadExternalRefs } from '../../core/externalRefs';
import { lintSchema } from '../../core/schemaLinter';
import { isSchemaText } from '../../core/schemaDetection';

const { readMetaSchema, isMetaSchemaTarget, dialectKeywords, useCacheForDialects } = require('../../editor/dialectSources');
const { isJsonSchemaFile } = require('../../editor/schemaDocuments');
const { validateCurrentFile, validationDiagnostics } = require('../../editor/ValidationManager');
const { registerWorkspaceValidation } = require('../../editor/WorkspaceValidateCommand');
const { runCli } = require('../../cli/cli');

const DRAFT_2020 = 'https://json-schema.org/draft/2020-12/schema';
const META_URI = 'https://example.com/meta/units';

/** A 2020-12 dialect adding a `unit` keyword. */
const META = {
  $schema: DRAFT_2020,
  $id: META_URI,
  $vocabulary: { 'https://json-schema.org/draft/2020-12/vocab/core': true, 'https://example.com/vocab/units': false },
  $dynamicAnchor: 'meta',
  allOf: [{ $ref: DRAFT_2020 }],
  properties: { unit: { type: 'string' } },
};

/** A schema in that dialect: `prefixItems` only works under 2020-12. */
const SCHEMA = {
  $schema: META_URI,
  type: 'object',
  properties: { weight: { type: 'number', unit: 'kg' }, pair: { prefixItems: [{ type: 'string' }] } },
};

suite('[F03-FR-24] dialects — telling drafts, known dialects and meta-schemas apart', () => {
  test('standard draft URIs keep their draft; anything else is a custom dialect', () => {
    assert.strictEqual(standardDraftOf(DRAFT_2020), '2020-12');
    assert.strictEqual(standardDraftOf('https://json-schema.org/draft/2019-09/schema'), '2019-09');
    assert.strictEqual(standardDraftOf('http://json-schema.org/draft-04/schema#'), 'draft-04');
    assert.strictEqual(standardDraftOf('http://json-schema.org/draft-06/schema#'), 'draft-06');
    assert.strictEqual(standardDraftOf('http://json-schema.org/draft-07/schema#'), 'draft-07');
    assert.strictEqual(standardDraftOf('http://json-schema.org/schema#'), 'draft-07');
    assert.strictEqual(standardDraftOf(META_URI), undefined);
  });

  test('the OpenAPI 3.1 dialect is known offline, as 2020-12 with the OAS keywords', () => {
    const oas = knownDialect('https://spec.openapis.org/oas/3.1/dialect/base');
    assert.strictEqual(oas?.draft, '2020-12');
    assert.ok(oas?.keywords.includes('discriminator'));
    assert.strictEqual(needsMetaSchema('https://spec.openapis.org/oas/3.1/dialect/base'), false);
    assert.strictEqual(needsMetaSchema(DRAFT_2020), false);
    assert.strictEqual(needsMetaSchema(META_URI), true);
  });

  test('a meta-schema is read as the draft it is written in', () => {
    assert.strictEqual(metaSchemaDraft(META), '2020-12');
    assert.strictEqual(metaSchemaDraft({ $schema: 'https://spec.openapis.org/oas/3.1/dialect/base' }), '2020-12');
    assert.strictEqual(metaSchemaDraft({ $schema: META_URI }), undefined);
    assert.strictEqual(metaSchemaDraft('nope'), undefined);
  });

  test('[F34-FR-14] meta-schema markers: $vocabulary, the meta anchor, or extending a standard meta-schema', () => {
    assert.strictEqual(looksLikeMetaSchema(META), true);
    assert.strictEqual(looksLikeMetaSchema({ $schema: DRAFT_2020, $dynamicAnchor: 'meta' }), true);
    assert.strictEqual(looksLikeMetaSchema({ $schema: DRAFT_2020, allOf: [{ $ref: DRAFT_2020 }, true] }), true);
    assert.strictEqual(looksLikeMetaSchema({ $schema: 'http://json-schema.org/draft-07/schema#', $ref: 'http://json-schema.org/draft-07/schema#' }), true);
    assert.strictEqual(looksLikeMetaSchema({ $schema: DRAFT_2020, type: 'object' }), false, 'an ordinary schema');
    assert.strictEqual(looksLikeMetaSchema({ $schema: META_URI, $vocabulary: {} }), false, 'not written in a standard draft');
    assert.strictEqual(looksLikeMetaSchema(undefined), false);
  });

  test('[F17-FR-22] declared keywords: the meta-schema properties and those of what it extends', () => {
    const vocab = { $id: 'https://example.com/meta/vocab', properties: { precision: {} } };
    const meta = { ...META, allOf: [{ $ref: DRAFT_2020 }, { $ref: 'vocab' }, { $ref: 'missing' }], $ref: 'units' };
    const resolved: string[] = [];
    const keywords = declaredKeywords(META_URI, meta, target => {
      resolved.push(target);
      return target === 'https://example.com/meta/vocab' ? vocab : target === META_URI ? meta : undefined;
    });
    assert.deepStrictEqual([...keywords].sort(), ['precision', 'unit']);
    assert.strictEqual(resolved.filter(target => target === DRAFT_2020).length, 0, 'standard meta-schemas are never resolved');
    assert.deepStrictEqual([...declaredKeywords(META_URI, { properties: { a: {} }, $id: '::bad' })], ['a']);
    assert.ok(declaredKeywords('https://spec.openapis.org/oas/3.1/dialect/base', undefined).has('xml'));
  });

  test('the fallback notice names the meta-schema and the reason', () => {
    assert.match(metaSchemaFallbackNotice(META_URI, 'offline'), /"https:\/\/example\.com\/meta\/units" could not be loaded \(offline\).*inferred/);
  });
});

suite('[F03-FR-24] the validation pipeline under a custom meta-schema', () => {
  test('the draft comes from the meta-schema, else from the keywords used', () => {
    assert.strictEqual(draftOf(SCHEMA, META), '2020-12');
    assert.strictEqual(draftOf(SCHEMA), '2020-12', 'inferred: prefixItems is 2020-12 only');
    assert.strictEqual(draftOf({ $schema: META_URI, type: 'string' }), 'draft-07', 'inferred: nothing newer used');
    assert.strictEqual(draftOf({ $schema: 'https://spec.openapis.org/oas/3.1/dialect/base' }), '2020-12');
  });

  test('the meta-schema URI resolves against $id or the base, and standard ones have none', () => {
    assert.strictEqual(customMetaSchemaUri(SCHEMA), META_URI);
    assert.strictEqual(customMetaSchemaUri({ $schema: 'meta.json#' }, 'file:///ws/s.json'), 'file:///ws/meta.json');
    assert.strictEqual(customMetaSchemaUri({ $schema: 'meta.json', $id: 'https://x.test/a/s.json' }, 'file:///ws/s.json'), 'https://x.test/a/meta.json');
    assert.strictEqual(customMetaSchemaUri({ $schema: 'meta.json' }), 'meta.json', 'nothing to resolve against');
    assert.strictEqual(customMetaSchemaUri({ $schema: DRAFT_2020 }), undefined);
    assert.strictEqual(customMetaSchemaUri({ $schema: 'https://spec.openapis.org/oas/3.1/dialect/base' }), undefined);
    assert.strictEqual(customMetaSchemaUri({ type: 'string' }), undefined);
    assert.strictEqual(customMetaSchemaUri([]), undefined);
  });

  test('with the meta-schema loaded it compiles under its draft; unknown vocabulary keywords are annotations', () => {
    const validate = compileSchema(SCHEMA, { allErrors: true, strict: false }, { externals: new Map([[META_URI, META]]) });
    assert.strictEqual(validate({ weight: 2, pair: ['a'] }), true);
    assert.strictEqual(validate({ weight: 'x', pair: [1] }), false);
    assert.deepStrictEqual(validate.errors!.map(e => e.instancePath).sort(), ['/pair/0', '/weight']);
  });

  test('without it validation still runs, under the inferred draft, instead of refusing', () => {
    const validate = compileSchema(SCHEMA, { allErrors: true, strict: false });
    assert.strictEqual(validate({ pair: [1] }), false, 'prefixItems enforced by the inferred 2020-12');
  });

  test('a draft-04 meta-schema normalises the schema like a draft-04 one', () => {
    const meta4 = { $schema: 'http://json-schema.org/draft-04/schema#', id: 'https://example.com/m4', properties: {} };
    const validate = compileSchema({ $schema: 'https://example.com/m4', minimum: 1, exclusiveMinimum: true }, { strict: false },
      { externals: new Map([['https://example.com/m4', meta4]]) });
    assert.strictEqual(validate(1), false);
    assert.strictEqual(validate(2), true);
  });

  test('the F03-FR-19 loader loads the meta-schema, or reports that it could not, once', async () => {
    const loaded = await loadExternalRefs(SCHEMA, 'file:///ws/s.json', async uri => {
      if (uri === META_URI) { return META; }
      throw new Error('unexpected');
    });
    assert.deepStrictEqual([...loaded.documents.keys()], [META_URI]);
    assert.strictEqual(loaded.metaSchemaNotice, undefined);

    const offline = await loadExternalRefs(SCHEMA, 'file:///ws/s.json', async () => { throw new Error('offline'); });
    assert.match(offline.metaSchemaNotice!, /could not be loaded \(offline\)/);
    assert.deepStrictEqual(offline.failures, [], 'not a $ref failure');

    const empty = await loadExternalRefs(SCHEMA, 'file:///ws/s.json', async () => undefined);
    assert.match(empty.metaSchemaNotice!, /could not be loaded/);

    const standard = await loadExternalRefs({ $schema: DRAFT_2020 }, 'file:///ws/s.json', async () => { throw new Error('never'); });
    assert.strictEqual(standard.metaSchemaNotice, undefined);
  });
});

suite('[F17-FR-22] no-unknown-keywords and a custom dialect', () => {
  const unknown = (text: string, declared?: ReadonlySet<string>) =>
    lintSchema(text, 'json', { declaredKeywords: declared })
      .filter(f => f.ruleId === 'no-unknown-keywords').map(f => f.message);

  test('keywords the meta-schema declares are not reported; others still are', () => {
    const text = JSON.stringify({ $schema: META_URI, type: 'object', unit: 'kg', bogus: 1 });
    assert.strictEqual(unknown(text).length, 2);
    assert.deepStrictEqual(unknown(text, new Set(['unit'])), ['Unknown schema keyword "bogus".']);
  });

  test('the OpenAPI dialect keywords are known without loading anything', () => {
    const text = JSON.stringify({ $schema: 'https://spec.openapis.org/oas/3.1/dialect/base', discriminator: {}, example: 1, bogus: 1 });
    assert.deepStrictEqual(unknown(text), ['Unknown schema keyword "bogus".']);
  });
});

suite('[F34-FR-14] custom meta-schemas in the editor', () => {
  let dir: string;
  setup(() => {
    vscode.resetAll();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsp-dialect-'));
    useCacheForDialects({ readCached: () => undefined });
  });
  teardown(() => fs.rmSync(dir, { recursive: true, force: true }));

  function write(rel: string, content: unknown): string {
    const abs = path.join(dir, rel);
    fs.writeFileSync(abs, typeof content === 'string' ? content : JSON.stringify(content));
    return abs;
  }

  test('detection takes a $schema the caller recognises as a meta-schema as a schema declaration', () => {
    const text = JSON.stringify({ $schema: 'meta.json', type: 'string' });
    assert.strictEqual(isSchemaText(text, 'json', '/ws/a.json', 'auto'), false, 'without a resolver it is a binding');
    assert.strictEqual(isSchemaText(text, 'json', '/ws/a.json', 'strict', ref => ref === 'meta.json'), true);
    assert.strictEqual(isSchemaText('$schema: meta.json\ntype: string\n', 'yaml', '/ws/a.yaml', 'strict', () => true), true);
  });

  test('a local meta-schema is read from disk, and re-read when it changes', () => {
    const meta = write('meta.json', META);
    const doc = path.join(dir, 'a.json');
    assert.deepStrictEqual(readMetaSchema('meta.json#', doc), META);
    assert.deepStrictEqual(readMetaSchema(pathToFileURL(meta).href, doc), META);
    fs.writeFileSync(meta, JSON.stringify({ changed: true }));
    fs.utimesSync(meta, new Date(), new Date(Date.now() + 5000));
    assert.deepStrictEqual(readMetaSchema('meta.json', doc), { changed: true });
    assert.strictEqual(readMetaSchema('missing.json', doc), undefined);
    assert.strictEqual(readMetaSchema('urn:example:meta', doc), undefined, 'no reader for other schemes');
  });

  test('a remote meta-schema comes from the cache only, a miss retried later', () => {
    let reads = 0;
    let cached: string | undefined;
    useCacheForDialects({ readCached: (url: string) => { reads++; return url === META_URI ? cached : undefined; } });
    assert.strictEqual(readMetaSchema(META_URI, '/ws/a.json'), undefined);
    cached = JSON.stringify(META);
    assert.strictEqual(readMetaSchema(META_URI, '/ws/a.json'), undefined, 'a recent miss is remembered');
    useCacheForDialects({ readCached: (url: string) => { reads++; return url === META_URI ? cached : undefined; } });
    assert.deepStrictEqual(readMetaSchema(META_URI, '/ws/a.json'), META);
    const before = reads;
    readMetaSchema(META_URI, '/ws/a.json');
    assert.strictEqual(reads, before, 'a hit is parsed once');
    useCacheForDialects({ readCached: () => { throw new Error('no storage'); } });
    assert.strictEqual(readMetaSchema(META_URI, '/ws/a.json'), undefined, 'an unreadable cache is a miss');
  });

  test('a document whose $schema resolves to a meta-schema is a schema; one bound to an ordinary schema is data', () => {
    write('meta.json', META);
    write('person.schema.json', { $schema: DRAFT_2020, type: 'object' });
    const doc = (text: string) => ({ languageId: 'json', version: 1, getText: () => text, uri: { fsPath: path.join(dir, 'x.json'), path: path.join(dir, 'x.json') } });
    assert.strictEqual(isJsonSchemaFile(doc(JSON.stringify({ $schema: 'meta.json', type: 'string' }))), true);
    assert.strictEqual(isJsonSchemaFile(doc(JSON.stringify({ $schema: './person.schema.json', name: 'Ada' }))), false);
    assert.strictEqual(isJsonSchemaFile(doc(JSON.stringify({ $schema: 'https://spec.openapis.org/oas/3.1/dialect/base' }))), true);
    assert.strictEqual(isMetaSchemaTarget(DRAFT_2020, path.join(dir, 'x.json')), false, 'a standard draft is handled by isMetaSchemaUri');
  });

  test('[F17-FR-22] the declared keywords come from the local meta-schema and what it extends', () => {
    write('vocab.json', { properties: { precision: {} } });
    write('meta.json', { ...META, $id: undefined, allOf: [{ $ref: 'vocab.json' }] });
    const docPath = path.join(dir, 'a.json');
    const keywords = dialectKeywords(JSON.stringify({ $schema: 'meta.json' }), 'json', docPath);
    assert.deepStrictEqual([...keywords].sort(), ['precision', 'unit']);
    assert.deepStrictEqual([...dialectKeywords('$schema: meta.json\n', 'yaml', docPath)].sort(), ['precision', 'unit']);
    assert.strictEqual(dialectKeywords(JSON.stringify({ $schema: DRAFT_2020 }), 'json', docPath), undefined);
    assert.strictEqual(dialectKeywords(JSON.stringify({ $schema: 'gone.json' }), 'json', docPath), undefined);
    assert.strictEqual(dialectKeywords('[1]', 'json', docPath), undefined);
    assert.strictEqual(dialectKeywords('type: string\n', 'yaml', docPath), undefined);
  });

  test('[F03-FR-24] an unloadable meta-schema is reported once per schema and validation goes on', async () => {
    const schemaFile = write('weights.schema.json', SCHEMA);
    vscode.setConfig('json', 'schemas', [{ url: schemaFile, fileMatch: ['data.json'] }]);
    vscode.workspace.asRelativePath.callsFake(() => 'data.json');
    const text = JSON.stringify({ weight: 'heavy' });
    vscode.window.activeTextEditor = {
      document: { languageId: 'json', getText: () => text, uri: { fsPath: path.join(dir, 'data.json') }, positionAt: () => new vscode.Position(0, 0) },
    };
    const auth = { fetchText: async () => { throw new Error('offline'); } };
    await validateCurrentFile(auth)();
    await validateCurrentFile(auth)();
    const notices = vscode.window.showWarningMessage.getCalls().filter(c => /could not be loaded/.test(c.args[0]));
    assert.strictEqual(notices.length, 1);
    assert.match(validationDiagnostics.set.lastCall.args[1][0].message, /weight: must be number/);
  });

  test('workspace validation lints a dialect schema with its keywords and does not validate it against its meta-schema', async () => {
    write('meta.json', META);
    const schemaFile = write('weights.schema.json', { $schema: './meta.json', type: 'object', unit: 'kg', bogus: 1 });
    vscode.workspace.workspaceFolders = [{ uri: { fsPath: dir }, name: 'ws', index: 0 }] as never;
    vscode.workspace.getWorkspaceFolder.callsFake(() => ({ uri: { fsPath: dir }, name: 'ws' }));
    vscode.workspace.findFiles.resolves([{ fsPath: schemaFile, scheme: 'file', toString: () => schemaFile }]);
    const context = { subscriptions: [] as unknown[] };
    registerWorkspaceValidation(context, { fetchText: async () => '{}' }, { getOriginalUrl: () => undefined, readCached: () => undefined });
    const collection = vscode.languages.createDiagnosticCollection.lastCall.returnValue;
    const call = vscode.commands.registerCommand.getCalls().find(c => c.args[0] === 'jsonschema.validateWorkspace');
    await call!.args[1]();
    const messages = collection.set.getCalls().flatMap((c: { args: [unknown, Array<{ message: string }>] }) => c.args[1].map(d => d.message));
    assert.ok(messages.some((m: string) => /Unknown schema keyword "bogus"/.test(m)));
    assert.ok(!messages.some((m: string) => /"unit"/.test(m)), 'the declared keyword is known');
    assert.ok(!messages.some((m: string) => /Cannot load schema/.test(m)), 'not treated as a binding');
    vscode.workspace.workspaceFolders = undefined;
  });
});

suite('[F03-FR-24][F17-FR-22] the CLI and custom meta-schemas', () => {
  function makeIO(files: Record<string, string>, remote: Record<string, string> = {}) {
    return {
      cwd: '/w',
      version: '9.9.9',
      readFile(abs: string): string {
        if (!(abs in files)) { throw new Error(`ENOENT: ${abs}`); }
        return files[abs];
      },
      async fetchText(url: string): Promise<string> {
        if (!(url in remote)) { throw new Error(`HTTP 404 ${url}`); }
        return remote[url];
      },
      walk: () => Object.keys(files),
    };
  }

  test('validate loads a remote meta-schema and compiles under its draft', async () => {
    const io = makeIO({ '/w/s.json': JSON.stringify(SCHEMA), '/w/d.json': JSON.stringify({ pair: [1] }) }, { [META_URI]: JSON.stringify(META) });
    const result = await runCli(['validate', 'd.json', '--schema', 's.json'], io);
    assert.strictEqual(result.code, 1);
    assert.match(result.stdout, /pair\/0/);
    assert.strictEqual(result.stderr, '');
  });

  test('an unreachable meta-schema is said once on stderr and validation still runs', async () => {
    const io = makeIO({ '/w/s.json': JSON.stringify(SCHEMA), '/w/a.json': '{"weight":1}', '/w/b.json': '{"weight":2}' });
    const result = await runCli(['validate', 'a.json', 'b.json', '--schema', 's.json'], io);
    assert.strictEqual(result.code, 0);
    assert.strictEqual(result.stderr.match(/could not be loaded/g)?.length, 1);
  });

  test('lint knows the keywords of a local meta-schema and never fetches a remote one', async () => {
    const io = makeIO({
      '/w/meta.json': JSON.stringify({ ...META, $id: undefined, allOf: [{ $ref: 'vocab.json' }, { $ref: 'https://example.com/v' }] }),
      '/w/vocab.json': JSON.stringify({ properties: { precision: {} } }),
      '/w/s.json': JSON.stringify({ $schema: 'meta.json', description: 'd', unit: 'kg', precision: 2, bogus: 1 }),
      '/w/r.json': JSON.stringify({ $schema: META_URI, description: 'd', unit: 'kg' }),
      '/w/m.json': JSON.stringify({ $schema: 'missing.json', description: 'd', unit: 'kg' }),
    });
    const local = await runCli(['lint', 's.json'], io);
    assert.match(local.stdout, /bogus/);
    assert.doesNotMatch(local.stdout, /"unit"|"precision"/);
    assert.match((await runCli(['lint', 'r.json'], io)).stdout, /"unit"/, 'remote: not fetched, so not declared');
    assert.match((await runCli(['lint', 'm.json'], io)).stdout, /"unit"/, 'missing local meta-schema');
  });
});

suite('[S01-SR-12] files a document names are read only when they are regular files', () => {
  const { readRegularFile, readRegularFileSync, MAX_REFERENCED_FILE_BYTES } = require('../../editor/localRead');
  let dir: string;
  setup(() => {
    vscode.resetAll();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsp-localread-'));
  });
  teardown(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('a regular file is read with its modification time; a directory and an oversized file are refused', async () => {
    const file = path.join(dir, 'meta.json');
    fs.writeFileSync(file, JSON.stringify(META));
    assert.deepStrictEqual(JSON.parse(readRegularFileSync(file).text), META);
    assert.strictEqual(typeof readRegularFileSync(file).mtimeMs, 'number');
    assert.deepStrictEqual(JSON.parse(await readRegularFile(file)), META);
    assert.throws(() => readRegularFileSync(dir), /not a regular file/);
    await assert.rejects(readRegularFile(dir), /not a regular file/);
    const big = path.join(dir, 'big.json');
    fs.writeFileSync(big, '');
    fs.truncateSync(big, MAX_REFERENCED_FILE_BYTES + 1);
    assert.throws(() => readRegularFileSync(big), /larger than 16 MiB/);
    await assert.rejects(readRegularFile(big), /larger than 16 MiB/);
  });

  test('a device named as a $schema is refused at once, not read until memory runs out', async function () {
    if (!fs.existsSync('/dev/zero')) { this.skip(); }
    assert.strictEqual(readMetaSchema('/dev/zero', path.join(dir, 'a.json')), undefined);
    assert.strictEqual(isJsonSchemaFile({
      languageId: 'json', version: 1, getText: () => '{"$schema": "/dev/zero"}', uri: { fsPath: path.join(dir, 'a.json'), path: path.join(dir, 'a.json') },
    }), false);
    await assert.rejects(readRegularFile('/dev/zero'), /not a regular file/);
  });

  test('a named pipe is refused without waiting for a writer', async function () {
    const fifo = path.join(dir, 'pipe.json');
    try {
      require('child_process').execFileSync('mkfifo', [fifo]);
    } catch {
      this.skip(); // no mkfifo (Windows)
    }
    assert.strictEqual(readMetaSchema(fifo, path.join(dir, 'a.json')), undefined);
    await assert.rejects(readRegularFile(fifo), /not a regular file/);
  });

  test('the $ref resolver and the watch modes refuse a device too', async function () {
    if (!fs.existsSync('/dev/zero')) { this.skip(); }
    const { makeResolver } = require('../../editor/schemaResolver');
    const { readSchemaFromDisk } = require('../../editor/watchModes');
    const { readFromDisk } = require('../../editor/deepDiffSides');
    const resolve = makeResolver({ fetchText: async () => '{}' }, { readCached: () => undefined }, path.join(dir, 'root.json'));
    await assert.rejects(resolve('/dev/zero', ''), /not a regular file/);
    await assert.rejects(resolve('./missing.json', ''), /looked for .*missing\.json\)\.$/);
    await assert.rejects(readSchemaFromDisk('/dev/zero'), /not a regular file/);
    await assert.rejects(readFromDisk('/dev/zero'), /not a regular file/);
  });

  test('a data file whose inline $schema names a device gets a load error, not a crash', async function () {
    if (!fs.existsSync('/dev/zero')) { this.skip(); }
    const text = '{"$schema": "/dev/zero", "a": 1}';
    vscode.window.activeTextEditor = {
      document: { languageId: 'json', getText: () => text, uri: { fsPath: path.join(dir, 'data.json') }, positionAt: () => new vscode.Position(0, 0) },
    };
    await validateCurrentFile({ fetchText: async () => { throw new Error('offline'); } })();
    assert.ok(vscode.window.showErrorMessage.getCalls().some(c => /not a regular file/.test(c.args[0])),
      vscode.window.showErrorMessage.getCalls().map(c => c.args[0]).join(' | '));
  });
});

suite('[F03-FR-24] the meta-schema notice comes from a run that could have loaded it', () => {
  test('an automatic run that misses a remote meta-schema in the cache says nothing; a manual run says so once', async () => {
    vscode.resetAll();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsp-notice-'));
    try {
      const schemaFile = path.join(dir, 'w.schema.json');
      fs.writeFileSync(schemaFile, JSON.stringify(SCHEMA));
      vscode.setConfig('json', 'schemas', [{ url: schemaFile, fileMatch: ['data.json'] }]);
      vscode.workspace.asRelativePath.callsFake(() => 'data.json');
      const text = JSON.stringify({ weight: 2 });
      const document = { languageId: 'json', getText: () => text, uri: { fsPath: path.join(dir, 'data.json') }, positionAt: () => new vscode.Position(0, 0) };
      vscode.window.activeTextEditor = { document };
      const auth = { fetchText: async () => { throw new Error('offline'); } };
      const cache = { readCached: () => undefined, getOriginalUrl: () => undefined };
      const notices = () => vscode.window.showWarningMessage.getCalls().filter(c => /could not be loaded/.test(c.args[0])).length;
      await validateCurrentFile(auth, cache, undefined, undefined, { silent: true, document })();
      assert.strictEqual(notices(), 0, 'a cache miss on an automatic run is not news');
      await validateCurrentFile(auth, cache)();
      assert.strictEqual(notices(), 1, 'the manual run, which tried the network, says so');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
