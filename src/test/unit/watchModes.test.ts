import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as sinon from 'sinon';
import * as vscode from '../mocks/vscode';
import type { Timers } from '../../core/watchDeps';

const { watchSchemaSaves, mayBeSchemaSource, readSchemaFromDisk } = require('../../editor/watchModes');
const { revalidateDependents, registerWorkspaceValidation } = require('../../editor/WorkspaceValidateCommand');
const { rerunSuitesFor, registerSchemaTests } = require('../../editor/SchemaTestsCommand');
const { BundleSyncs, registerBundleSync, bundleSchemaCommand, STOP_BUNDLE_SYNC_COMMAND } = require('../../editor/SchemaBundleCommand');

/** Manual timers: nothing fires until `flush()`. */
function manualTimers() {
  let next = 0;
  const pending = new Map<number, () => void>();
  const timers: Timers = {
    set: fn => { pending.set(++next, fn); return next; },
    clear: handle => { pending.delete(handle as number); },
  };
  return { timers, flush: () => { const due = [...pending.values()]; pending.clear(); due.forEach(fn => fn()); } };
}

const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 20));

function uriOf(fsPath: string) {
  return { fsPath, path: fsPath, scheme: 'file', toString: () => `file://${fsPath}` };
}

function savedDoc(fsPath: string, languageId = 'json', scheme = 'file') {
  return { uri: { ...uriOf(fsPath), scheme }, languageId };
}

function collection() {
  return { clear: sinon.stub(), set: sinon.stub(), delete: sinon.stub(), dispose: sinon.stub() };
}

let dir: string;
function write(rel: string, content: unknown): string {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  return abs;
}

/** Make `dir` the single workspace folder. */
function workspace(): void {
  vscode.workspace.workspaceFolders = [{ uri: uriOf(dir), name: 'ws', index: 0 }] as never;
  vscode.workspace.getWorkspaceFolder.callsFake((uri: { fsPath: string }) =>
    uri.fsPath.startsWith(dir + path.sep) ? { uri: uriOf(dir), name: 'ws' } : undefined);
  vscode.workspace.fs.readFile.callsFake(async (uri: { fsPath: string }) => fs.readFileSync(uri.fsPath));
}

const fakeAuth = { fetchText: async () => { throw new Error('no network'); } } as never;
const fakeCache = { getOriginalUrl: () => undefined, readCached: () => undefined } as never;

setup(() => {
  vscode.resetAll();
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jsp-watch-')));
});
teardown(() => {
  vscode.workspace.workspaceFolders = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

suite('watchModes — the debounced save listener', () => {
  test('[F20-FR-10] only JSON/YAML files on disk that are not suites count as schema sources', () => {
    assert.strictEqual(mayBeSchemaSource(savedDoc('/ws/a.json')), true);
    assert.strictEqual(mayBeSchemaSource(savedDoc('/ws/a.yaml', 'yaml')), true);
    assert.strictEqual(mayBeSchemaSource(savedDoc('/ws/a.toml', 'toml')), false);
    assert.strictEqual(mayBeSchemaSource(savedDoc('/ws/a.json', 'json', 'untitled')), false);
    assert.strictEqual(mayBeSchemaSource(savedDoc('/ws/a.schema.test.json')), false);
  });

  test('[F20-FR-10] saving a data file bound to a schema starts no scan; a schema still does', () => {
    const doc = (text: string) => ({ ...savedDoc('/ws/d.json'), version: 1, getText: () => text });
    assert.strictEqual(mayBeSchemaSource(doc('{"$schema": "./person.schema.json", "name": "Ada"}')), false);
    assert.strictEqual(mayBeSchemaSource(doc('{"$schema": "https://json-schema.org/draft/2020-12/schema"}')), true);
    assert.strictEqual(mayBeSchemaSource(doc('{"type": "string"}')), true, 'an unbound fragment may be a $ref target');
  });

  test('[F20-FR-10] saves are collected, debounced, and run only while enabled', async () => {
    const { timers, flush } = manualTimers();
    const context = { subscriptions: [] as Array<{ dispose(): void }> };
    let enabled = false;
    const runs: string[][] = [];
    watchSchemaSaves(context, () => enabled, async (changed: string[]) => { runs.push(changed); }, timers);
    const onSave = vscode.workspace.onDidSaveTextDocument.lastCall.args[0];

    onSave(savedDoc('/ws/a.json'));
    flush();
    assert.deepStrictEqual(runs, [], 'disabled: nothing is queued');

    enabled = true;
    onSave(savedDoc('/ws/a.json'));
    onSave(savedDoc('/ws/b.json'));
    onSave(savedDoc('/ws/c.toml', 'toml'));
    assert.deepStrictEqual(runs, [], 'nothing runs on the typing/save path itself');
    flush();
    assert.deepStrictEqual(runs, [['/ws/a.json', '/ws/b.json']]);
    assert.strictEqual(context.subscriptions.length, 2, 'the listener and the debouncer are disposed with the extension');
  });

  test('[F20-FR-10] a failing run is swallowed, and disposal cancels a pending one', async () => {
    const { timers, flush } = manualTimers();
    const context = { subscriptions: [] as Array<{ dispose(): void }> };
    let calls = 0;
    watchSchemaSaves(context, () => true, async () => { calls++; throw new Error('boom'); }, timers);
    const onSave = vscode.workspace.onDidSaveTextDocument.lastCall.args[0];
    onSave(savedDoc('/ws/a.json'));
    flush();
    await settle();
    assert.strictEqual(calls, 1);
    onSave(savedDoc('/ws/a.json'));
    context.subscriptions.forEach(s => s.dispose());
    flush();
    assert.strictEqual(calls, 1, 'nothing runs after disposal');
  });

  test('[F20-FR-10] readSchemaFromDisk parses JSON and YAML and rejects what does not parse', async () => {
    assert.deepStrictEqual(await readSchemaFromDisk(write('a.json', { type: 'string' })), { type: 'string' });
    assert.deepStrictEqual(await readSchemaFromDisk(write('a.yaml', 'type: number\n')), { type: 'number' });
    await assert.rejects(readSchemaFromDisk(write('bad.json', '{ nope')), /does not parse/);
  });
});

suite('[F20-FR-10] re-validating the data bound to a changed schema', () => {
  test('re-validates only the files bound to a schema that depends on the saved file', async () => {
    workspace();
    const shared = write('shared.json', { type: 'object', required: ['name'] });
    write('person.schema.json', { $schema: 'https://json-schema.org/draft/2020-12/schema', $ref: 'shared.json' });
    write('other.schema.json', { type: 'object' });
    const bound = write('ada.json', { $schema: './person.schema.json', age: 1 });
    const unrelated = write('cfg.json', { $schema: './other.schema.json' });
    const remote = write('remote.json', { $schema: 'https://example.com/s.json' });
    const unbound = write('plain.json', { hello: 'world' });
    const suite = write('person.schema.test.json', { schema: './person.schema.json', valid: [] });
    const toml = write('notes.txt', 'x');
    vscode.workspace.findFiles.resolves([bound, unrelated, remote, unbound, suite, toml, path.join(dir, 'vanished.json')].map(uriOf));
    const diagnostics = collection();

    const affected = await revalidateDependents(diagnostics, fakeAuth, fakeCache, [shared]);

    assert.deepStrictEqual(affected.map((u: { fsPath: string }) => u.fsPath), [bound]);
    assert.deepStrictEqual(diagnostics.delete.args.map(a => a[0].fsPath), [bound], 'only that file is cleared');
    assert.strictEqual(diagnostics.clear.callCount, 0, 'the rest of the collection is kept');
    const set = diagnostics.set.args.find(a => a[0].fsPath === bound);
    assert.ok(set, 'the bound file was re-validated');
    assert.match(set![1][0].message, /name/);
  });

  test('a save of the schema itself counts, and no workspace means nothing to do', async () => {
    assert.deepStrictEqual(await revalidateDependents(collection(), fakeAuth, fakeCache, ['/x.json']), []);
    workspace();
    const schema = write('s.schema.json', { type: 'object', properties: { n: { type: 'number' } } });
    const data = write('d.json', { $schema: './s.schema.json', n: 1 });
    vscode.workspace.findFiles.resolves([uriOf(data)]);
    const diagnostics = collection();
    const affected = await revalidateDependents(diagnostics, fakeAuth, fakeCache, [schema]);
    assert.deepStrictEqual(affected.map((u: { fsPath: string }) => u.fsPath), [data]);
    assert.strictEqual(diagnostics.set.callCount, 0, 'a valid file publishes nothing after its diagnostics are cleared');
  });

  test('the setting gates the save listener the command registers', async () => {
    workspace();
    const context = { subscriptions: [] as unknown[] };
    registerWorkspaceValidation(context, fakeAuth, fakeCache);
    assert.ok(vscode.workspace.onDidSaveTextDocument.called);
    vscode.setConfig('jsonschema.validation', 'onSchemaChange', true);
    const onSave = vscode.workspace.onDidSaveTextDocument.lastCall.args[0];
    onSave(savedDoc(path.join(dir, 'x.json')));
    await new Promise(resolve => setTimeout(resolve, 600));
    assert.ok(vscode.workspace.findFiles.called, 'the debounced run reached discovery');
  });
});

suite('[F29-FR-15] re-running the suites guarding a changed schema', () => {
  test('runs the suites whose schema is or references the saved file, and no other', async () => {
    workspace();
    const name = write('name.json', { type: 'string', minLength: 2 });
    write('person.schema.json', { type: 'object', properties: { name: { $ref: 'name.json' } } });
    write('other.schema.json', { type: 'number' });
    const guarding = write('person.schema.test.json', { schema: './person.schema.json', valid: [{ name: 'A' }] });
    const other = write('other.schema.test.json', { schema: './other.schema.json', valid: [1] });
    const broken = write('broken.schema.test.json', '{ nope');
    vscode.workspace.findFiles.resolves([guarding, other, broken].map(uriOf));
    const diagnostics = collection();

    const ran = await rerunSuitesFor(diagnostics, [name]);

    assert.deepStrictEqual(ran.map((u: { fsPath: string }) => u.fsPath), [guarding]);
    assert.strictEqual(diagnostics.clear.callCount, 0, 'other suites keep their diagnostics');
    assert.strictEqual(diagnostics.set.callCount, 1);
    assert.strictEqual(diagnostics.set.firstCall.args[0].fsPath, guarding);
    assert.strictEqual(diagnostics.set.firstCall.args[1].length, 1, 'the failing case is reported');
  });

  test('nothing matching runs nothing', async () => {
    workspace();
    vscode.workspace.findFiles.resolves([]);
    const diagnostics = collection();
    assert.deepStrictEqual(await rerunSuitesFor(diagnostics, [path.join(dir, 'x.json')]), []);
    assert.strictEqual(diagnostics.set.callCount, 0);
  });

  test('the setting gates the save listener the command registers', async () => {
    workspace();
    registerSchemaTests({ subscriptions: [] } as never);
    vscode.setConfig('jsonschema.tests', 'onSave', true);
    const onSave = vscode.workspace.onDidSaveTextDocument.lastCall.args[0];
    onSave(savedDoc(path.join(dir, 'x.json')));
    await new Promise(resolve => setTimeout(resolve, 600));
    assert.ok(vscode.workspace.findFiles.calledWith('**/*.schema.test.json'));
  });
});

suite('[F14-FR-13] keeping a bundle in sync', () => {
  function rootSchema(city = 'string') {
    write('address.json', { type: 'object', properties: { city: { type: city } } });
    return write('root.json', {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      properties: { home: { $ref: 'address.json' } },
    });
  }

  test('rebuilds the target, debounced, when the root or a referenced file is saved', async () => {
    const root = rootSchema();
    const target = path.join(dir, 'out.json');
    const { timers, flush } = manualTimers();
    const syncs = new BundleSyncs(fakeAuth, fakeCache, timers);
    const onSave = vscode.workspace.onDidSaveTextDocument.lastCall.args[0];
    await syncs.start(root, target, 'json');
    assert.deepStrictEqual(syncs.targets, [target]);
    assert.match(vscode.window.createStatusBarItem.lastCall.returnValue.text, /Bundle sync: out\.json/);

    onSave(savedDoc(path.join(dir, 'unrelated.json')));
    onSave(savedDoc(target));
    flush();
    await settle();
    assert.ok(!fs.existsSync(target), 'neither an unrelated file nor the target itself triggers a rebuild');

    rootSchema('number');
    onSave(savedDoc(path.join(dir, 'address.json')));
    flush();
    await settle();
    const bundled = JSON.parse(fs.readFileSync(target, 'utf-8'));
    assert.strictEqual(bundled.$defs.address.properties.city.type, 'number');
    assert.strictEqual(bundled.properties.home.$ref, '#/$defs/address');
    syncs.dispose();
  });

  test('a YAML root is written as YAML; a broken root warns and keeps the sync', async () => {
    write('address.json', { type: 'string' });
    const root = write('root.yaml', 'properties:\n  a:\n    $ref: address.json\n');
    const target = path.join(dir, 'out.yaml');
    const syncs = new BundleSyncs(fakeAuth, fakeCache);
    await syncs.start(root, target, 'yaml');
    await syncs.rebuild(target);
    assert.match(fs.readFileSync(target, 'utf-8'), /\$defs:/);

    write('root.yaml', ': : nope [');
    await syncs.rebuild(target);
    assert.match(vscode.window.showWarningMessage.lastCall.args[0], /Bundle sync for out\.yaml failed/);
    assert.deepStrictEqual(syncs.targets, [target]);
    await syncs.rebuild(path.join(dir, 'not-synced.json'));
    syncs.dispose();
  });

  test('stopping: none, the only one, or a pick among several', async () => {
    const root = rootSchema();
    const syncs = new BundleSyncs(fakeAuth, fakeCache);
    const status = vscode.window.createStatusBarItem.lastCall.returnValue;
    await syncs.stop();
    assert.match(vscode.window.showInformationMessage.lastCall.args[0], /No bundle is being kept in sync/);

    await syncs.start(root, path.join(dir, 'a.json'), 'json');
    await syncs.stop();
    assert.deepStrictEqual(syncs.targets, []);
    assert.ok(status.hide.called);

    await syncs.start(root, path.join(dir, 'a.json'), 'json');
    await syncs.start(root, path.join(dir, 'b.json'), 'json');
    assert.match(status.text, /2 bundles/);
    vscode.window.showQuickPick.resolves(undefined);
    await syncs.stop();
    assert.strictEqual(syncs.targets.length, 2, 'dismissing the pick stops nothing');
    vscode.window.showQuickPick.callsFake(async (items: Array<{ target: string }>) => items[1]);
    await syncs.stop();
    assert.deepStrictEqual(syncs.targets, [path.join(dir, 'b.json')]);
    await syncs.start(root, path.join(dir, 'c.json'), 'json');
    vscode.window.showQuickPick.callsFake(async (items: Array<{ target: string }>) => items[0]);
    await syncs.stop();
    assert.deepStrictEqual(syncs.targets, [], '"All" stops every sync');
    syncs.dispose();
  });

  test('one rebuild per target at a time: a save meanwhile runs once more, after it', async () => {
    const root = write('remote-root.json', { properties: { a: { $ref: 'https://e.test/a.json' } } });
    const target = path.join(dir, 'remote-out.json');
    const answers: Array<(text: string) => void> = [];
    const gatedAuth = { fetchText: () => new Promise<string>(resolve => answers.push(resolve)) } as never;
    const syncs = new BundleSyncs(gatedAuth, fakeCache);
    await syncs.start(root, target, 'json');

    const first = syncs.rebuild(target);
    const second = syncs.rebuild(target);
    assert.strictEqual(first, second, 'a save during a rebuild joins it');
    await settle();
    assert.strictEqual(answers.length, 1, 'the second rebuild waits for the first');
    answers[0](JSON.stringify({ type: 'string' }));
    await settle();
    assert.strictEqual(answers.length, 2, 'then runs once more');
    answers[1](JSON.stringify({ type: 'number' }));
    await first;
    assert.strictEqual(JSON.parse(fs.readFileSync(target, 'utf-8')).$defs.a.type, 'number', 'the newest build is the one on disk');

    const stopped = syncs.rebuild(target);
    await settle();
    fs.rmSync(target);
    await syncs.stop(target);
    answers[2](JSON.stringify({ type: 'boolean' }));
    await stopped;
    assert.ok(!fs.existsSync(target), 'a bundle stopped mid-rebuild is not written');
    syncs.dispose();
  });

  test('registration wires the stop command and disposes the registry', async () => {
    const context = { subscriptions: [] as unknown[] };
    const syncs = registerBundleSync(context, fakeAuth, fakeCache);
    assert.ok(context.subscriptions.includes(syncs));
    const call = vscode.commands.registerCommand.getCalls().find(c => c.args[0] === STOP_BUNDLE_SYNC_COMMAND);
    assert.ok(call);
    await call!.args[1]();
    assert.match(vscode.window.showInformationMessage.lastCall.args[0], /No bundle/);
  });

  test('the bundle command offers the synced mode for a saved file and writes the chosen target', async () => {
    const root = rootSchema();
    const text = fs.readFileSync(root, 'utf-8');
    vscode.window.activeTextEditor = { document: { languageId: 'json', getText: () => text, uri: uriOf(root) } } as never;
    const syncs = new BundleSyncs(fakeAuth, fakeCache);
    let offered: Array<{ id: string }> = [];
    vscode.window.showQuickPick.callsFake(async (items: Array<{ id: string }>) => {
      offered = items;
      return items.find(i => i.id === 'sync');
    });
    const target = path.join(dir, 'root.bundled.json');
    vscode.window.showSaveDialog.callsFake(async (opts: { defaultUri: { fsPath: string } }) => {
      assert.strictEqual(opts.defaultUri.fsPath, target, 'defaults beside the root');
      return uriOf(target);
    });

    await bundleSchemaCommand(fakeAuth, fakeCache, syncs)();

    assert.deepStrictEqual(offered.map(i => i.id), ['bundle', 'dereference', 'sync']);
    assert.strictEqual(JSON.parse(fs.readFileSync(target, 'utf-8')).properties.home.$ref, '#/$defs/address');
    assert.deepStrictEqual(syncs.targets, [target]);
    assert.ok(!vscode.workspace.openTextDocument.called, 'no untitled editor in synced mode');
    syncs.dispose();
  });

  test('the synced mode refuses to overwrite the root and stops on a dismissed dialog', async () => {
    const root = rootSchema();
    const text = fs.readFileSync(root, 'utf-8');
    vscode.window.activeTextEditor = { document: { languageId: 'json', getText: () => text, uri: uriOf(root) } } as never;
    const syncs = new BundleSyncs(fakeAuth, fakeCache);
    vscode.window.showQuickPick.callsFake(async (items: Array<{ id: string }>) => items.find(i => i.id === 'sync'));
    await bundleSchemaCommand(fakeAuth, fakeCache, syncs)();
    assert.deepStrictEqual(syncs.targets, [], 'dismissed dialog');
    vscode.window.showSaveDialog.resolves(uriOf(root));
    await bundleSchemaCommand(fakeAuth, fakeCache, syncs)();
    assert.match(vscode.window.showErrorMessage.lastCall.args[0], /cannot overwrite the schema/);
    assert.deepStrictEqual(syncs.targets, []);
    syncs.dispose();
  });

  test('without a registry, or for an unsaved schema, the synced mode is not offered', async () => {
    let offered: Array<{ id: string }> = [];
    vscode.window.showQuickPick.callsFake(async (items: Array<{ id: string }>) => { offered = items; return undefined; });
    vscode.window.activeTextEditor = {
      document: { languageId: 'json', getText: () => '{"type":"object","$schema":"https://json-schema.org/draft/2020-12/schema"}', uri: { fsPath: 'Untitled-1', scheme: 'untitled' } },
    } as never;
    const syncs = new BundleSyncs(fakeAuth, fakeCache);
    await bundleSchemaCommand(fakeAuth, fakeCache, syncs)();
    assert.deepStrictEqual(offered.map(i => i.id), ['bundle', 'dereference']);
    syncs.dispose();
  });
});
