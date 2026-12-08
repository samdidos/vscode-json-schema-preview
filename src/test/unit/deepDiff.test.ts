import * as assert from 'assert';
import * as path from 'path';
import { deepDiffSchemas, type DeepSide } from '../../core/deepDiff';
import type { ResolvedDoc } from '../../core/schemaBundler';

/** A side whose references resolve from an in-memory file map, as F14's resolver would. */
function side(schema: unknown, files: Record<string, unknown>, rootId = '/w/person.json'): DeepSide {
  return {
    schema,
    rootId,
    resolve: async (uri: string, baseId: string): Promise<ResolvedDoc> => {
      const id = /^https?:/.test(uri) ? uri : path.posix.resolve(path.posix.dirname(baseId || rootId), uri);
      if (!(id in files)) { throw new Error(`no such file ${id}`); }
      return { id, schema: files[id] };
    },
  };
}

const PERSON = { type: 'object', properties: { address: { $ref: './address.json' } } };

suite('[F15-FR-14] deepDiffSchemas() — external targets compared', () => {
  test('a required property added inside a referenced file is breaking, naming the file', async () => {
    const before = { '/w/address.json': { type: 'object', properties: { street: { type: 'string' } } } };
    const after = { '/w/address.json': { type: 'object', properties: { street: { type: 'string' } }, required: ['street'] } };
    const entries = await deepDiffSchemas(side(PERSON, before), side(PERSON, after));
    assert.deepStrictEqual(entries.map(e => [e.path, e.kind, e.change]), [
      ['/$defs/address/required', 'breaking', 'required added: street (in address.json)'],
    ]);
  });

  test('identical targets produce no change, and origin comments never differ', async () => {
    const files = { '/w/address.json': { type: 'object', $comment: 'mine' } };
    const elsewhere = { '/x/y/address.json': { type: 'object', $comment: 'mine' } };
    const entries = await deepDiffSchemas(side(PERSON, files), side(PERSON, elsewhere, '/x/y/person.json'));
    assert.deepStrictEqual(entries, []);
  });

  test('nested and remote references are followed; the root\'s own $defs stay as they are', async () => {
    const schema = { $defs: { own: { type: 'string' } }, properties: { a: { $ref: './a.json' }, r: { $ref: 'https://e.com/r.json' } } };
    const before = { '/w/a.json': { properties: { b: { $ref: './b.json' } } }, '/w/b.json': { type: 'string' }, 'https://e.com/r.json': { enum: [1, 2] } };
    const after = { ...before, '/w/b.json': { type: 'number' }, 'https://e.com/r.json': { enum: [1] } };
    const entries = await deepDiffSchemas(side(schema, before), side(schema, after));
    const byPath = Object.fromEntries(entries.map(e => [e.path, e]));
    assert.strictEqual(byPath['/$defs/b/type'].kind, 'breaking');
    assert.match(byPath['/$defs/b/type'].change, /\(in b\.json\)/);
    assert.strictEqual(byPath['/$defs/r/enum'].kind, 'breaking');
    assert.match(byPath['/$defs/r/enum'].change, /\(in https:\/\/e\.com\/r\.json\)/);
    assert.ok(!entries.some(e => e.path.startsWith('/$defs/own')));
  });

  test('the same referenced file pairs up even when the bundler keyed it differently on each side', async () => {
    // Two files share a stem, so the bundler suffixes the second one it meets;
    // the new side meets them in the other order.
    const oldSchema = { properties: { x: { $ref: './a/common.json' }, y: { $ref: './b/common.json' } } };
    const newSchema = { properties: { y: { $ref: './b/common.json' }, x: { $ref: './a/common.json' } } };
    const before = { '/w/a/common.json': { type: 'string' }, '/w/b/common.json': { type: 'integer' } };
    const after = { ...before, '/w/b/common.json': { type: 'string' } };
    const entries = await deepDiffSchemas(side(oldSchema, before), side(newSchema, after));
    assert.deepStrictEqual(entries.map(e => [e.path, e.kind, e.change]), [
      ['/$defs/common_2/type', 'breaking', 'type(s) removed: integer (in b/common.json)'],
    ]);
  });

  test('a new file that took an old key moves aside, so the old file still pairs up', async () => {
    const oldSchema = { properties: { x: { $ref: './a/common.json' } } };
    const newSchema = { properties: { y: { $ref: './b/common.json' }, x: { $ref: './a/common.json' } } };
    const files = { '/w/a/common.json': { type: 'string' }, '/w/b/common.json': { type: 'integer' } };
    const entries = await deepDiffSchemas(side(oldSchema, files), side(newSchema, files));
    assert.ok(!entries.some(e => e.path.startsWith('/$defs/common/') || e.path === '/$defs/common'), JSON.stringify(entries));
    assert.ok(entries.some(e => e.path.startsWith('/$defs/common_moved')), JSON.stringify(entries));
  });

  test('a back-reference to the root points into it rather than embedding a copy', async () => {
    const schema = { type: 'object', properties: { child: { $ref: './child.json' } } };
    const files = { '/w/child.json': { properties: { parent: { $ref: './person.json' } } }, '/w/person.json': schema };
    assert.deepStrictEqual(await deepDiffSchemas(side(schema, files), side(schema, files)), []);
  });

  test('an existing $comment on a referenced document is kept apart from the origin note', async () => {
    const before = { '/w/address.json': { $comment: 'old note' } };
    const after = { '/w/address.json': { $comment: 'new note' } };
    const entries = await deepDiffSchemas(side(PERSON, before), side(PERSON, after));
    assert.deepStrictEqual(entries.map(e => [e.path, e.kind]), [['/$defs/address/$comment', 'informational']]);
  });
});

suite('[F15-FR-15] deepDiffSchemas() — unresolvable references are never "unchanged"', () => {
  test('a reference missing on both sides is reported once per side, as unclassified, naming it', async () => {
    const schema = { properties: { a: { $ref: './gone.json#/x' } } };
    const entries = await deepDiffSchemas(side(schema, {}), side(schema, {}));
    assert.deepStrictEqual(entries.map(e => [e.path, e.kind]), [
      ['/properties/a/$ref', 'unclassified'],
      ['/properties/a/$ref', 'unclassified'],
    ]);
    assert.match(entries[0].change, /"\.\/gone\.json#\/x" could not be resolved in the old schema/);
    assert.match(entries[1].change, /in the new schema.*no such file/);
    assert.strictEqual(entries[0].oldValue, './gone.json#/x');
    assert.strictEqual(entries[1].newValue, './gone.json#/x');
  });

  test('a reference that resolves on only one side is reported for that side, inside embedded documents too', async () => {
    const before = { '/w/address.json': { properties: { c: { $ref: './country.json' } } } };
    const after = { ...before, '/w/country.json': { type: 'string' } };
    const entries = await deepDiffSchemas(side(PERSON, before), side(PERSON, after));
    const unclassified = entries.filter(e => e.kind === 'unclassified');
    assert.ok(unclassified.length > 0 && unclassified.every(e => e.path === '/$defs/address/properties/c/$ref'));
    const named = unclassified.filter(e => /could not be resolved/.test(e.change));
    assert.strictEqual(named.length, 1);
    assert.match(named[0].change, /old schema/);
    assert.ok(entries.some(e => e.path === '/$defs/country' && e.kind === 'informational'));
  });

  test('the bundler aborting (too many documents) propagates', async () => {
    const many: Record<string, unknown> = {};
    const properties: Record<string, unknown> = {};
    for (let i = 0; i < 101; i++) { many[`/w/f${i}.json`] = {}; properties[`p${i}`] = { $ref: `./f${i}.json` }; }
    await assert.rejects(deepDiffSchemas(side({ properties }, many), side({ properties }, many)), /more than 100/);
  });
});

suite('[F15-FR-14][F26-FR-13] jstk diff --deep and the agent tool', () => {
  const { runCli, EXIT } = require('../../cli/cli');
  const { invokeAgentTool } = require('../../toolkit/agentTools');
  const files: Record<string, string> = {
    '/w/old/p.json': JSON.stringify(PERSON),
    '/w/old/address.json': '{"type":"object"}',
    '/w/new/p.json': JSON.stringify(PERSON),
    '/w/new/address.json': '{"type":"object","required":["street"]}',
  };
  const io = {
    cwd: '/w', version: '0',
    readFile(p: string): string { if (!(p in files)) { throw new Error('ENOENT'); } return files[p]; },
    async fetchText(): Promise<string> { throw new Error('offline'); },
    walk(): string[] { return Object.keys(files); },
  };

  test('without --deep the change is invisible; with it, it is breaking', async () => {
    assert.strictEqual((await runCli(['diff', 'old/p.json', 'new/p.json', '--check'], io)).code, EXIT.ok);
    const deep = await runCli(['diff', 'old/p.json', 'new/p.json', '--check', '--deep'], io);
    assert.strictEqual(deep.code, EXIT.finding);
    assert.match(deep.stdout, /required added: street \(in address\.json\)/);
    const listing = await runCli(['diff', 'old/p.json', 'new/p.json', '--deep', '--json'], io);
    assert.strictEqual(JSON.parse(listing.stdout).summary.breaking, 1);
  });

  test('an unreadable side is still a data error, and the bundler aborting is one too', async () => {
    assert.strictEqual((await runCli(['diff', 'old/missing.json', 'new/p.json', '--deep'], io)).code, EXIT.data);
    const properties: Record<string, unknown> = {};
    const many: Record<string, string> = {};
    for (let i = 0; i < 101; i++) { properties[`p${i}`] = { $ref: `./f${i}.json` }; many[`/w/m/f${i}.json`] = '{}'; }
    const big = { ...io, readFile: (p: string) => (p === '/w/m/s.json' ? JSON.stringify({ properties }) : many[p] ?? io.readFile(p)) };
    const r = await runCli(['diff', 'm/s.json', 'm/s.json', '--deep'], big);
    assert.strictEqual(r.code, EXIT.data);
    assert.match(r.stderr, /Cannot resolve the schemas' references/);
  });

  test('the jsonschema_diff tool takes deep: true', async () => {
    const shallow = await invokeAgentTool('jsonschema_diff', { oldSchemaFile: 'old/p.json', newSchemaFile: 'new/p.json' }, io);
    const deep = await invokeAgentTool('jsonschema_diff', { oldSchemaFile: 'old/p.json', newSchemaFile: 'new/p.json', deep: true }, io);
    assert.match(shallow.text, /"compatible": true/);
    assert.match(deep.text, /"compatible": false/);
  });
});
