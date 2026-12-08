import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscodeMock from '../mocks/vscode';
import { walkFiles } from '../../toolkit/nodeFs';
import { invokeAgentTool } from '../../toolkit/agentTools';

const { createInvoker, parseMcpArgs } = require('../../cli/mcp');
const { createWorkspaceIo, registerLanguageModelTools } = require('../../editor/LanguageModelTools');

const SCHEMA = JSON.stringify({ type: 'object', required: ['name'], properties: { name: { type: 'string' } } });

/** A real directory tree, so symlinks are real: `root/` and `other/` are roots,
 *  `outside/` is not, and `root/link.json` / `root/linkdir` point into it. */
function makeTree(): { base: string; root: string; other: string; outside: string; symlinks: boolean } {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jstk-confine-')));
  const root = path.join(base, 'root');
  const other = path.join(base, 'other');
  const outside = path.join(base, 'outside');
  for (const dir of [root, other, outside]) { fs.mkdirSync(dir); }
  fs.writeFileSync(path.join(root, 'schema.json'), SCHEMA);
  fs.writeFileSync(path.join(root, 'good.json'), '{"name":"Ada"}');
  fs.writeFileSync(path.join(root, 'escapes.json'), JSON.stringify({ $ref: '../outside/secret.json' }));
  fs.writeFileSync(path.join(root, 'remote-ref.json'), JSON.stringify({ $ref: 'https://example.test/s.json' }));
  fs.writeFileSync(path.join(other, 'data.json'), '{"name":"Bo"}');
  fs.writeFileSync(path.join(outside, 'secret.json'), '{"name":"secret"}');
  let symlinks = true;
  try {
    fs.symlinkSync(path.join(outside, 'secret.json'), path.join(root, 'link.json'));
    fs.symlinkSync(outside, path.join(root, 'linkdir'), 'dir');
  } catch {
    symlinks = false; // e.g. Windows without the privilege — those cases are skipped
  }
  return { base, root, other, outside, symlinks };
}

function nodeIo(cwd: string, fetched: string[] = []) {
  return {
    cwd,
    readFile: (p: string) => fs.readFileSync(p, 'utf-8'),
    fetchText: async (url: string) => { fetched.push(url); return SCHEMA; },
    walk: walkFiles,
  };
}

suite('[F33-FR-20] jstk mcp — file arguments stay inside the roots', () => {
  let tree: ReturnType<typeof makeTree>;
  setup(() => { tree = makeTree(); });
  teardown(() => { fs.rmSync(tree.base, { recursive: true, force: true }); });

  test('a relative argument resolves against the working directory and runs', async () => {
    const invoke = createInvoker(nodeIo(tree.root));
    const r = await invoke('jsonschema_validate', { dataFile: 'good.json', schemaFile: 'schema.json' });
    assert.strictEqual(r.isError, false, r.text);
    assert.strictEqual(JSON.parse(r.text).valid, true);
  });

  test('a path outside every root is a tool error naming the argument', async () => {
    const invoke = createInvoker(nodeIo(tree.root));
    const r = await invoke('jsonschema_validate', { dataFile: '../outside/secret.json', schemaFile: 'schema.json' });
    assert.strictEqual(r.isError, true);
    assert.match(r.text, /"dataFile" \(\.\.\/outside\/secret\.json\) resolves outside/);
    const abs = await invoke('jsonschema_lint', { schemaFile: path.join(tree.outside, 'secret.json') });
    assert.strictEqual(abs.isError, true);
    const list = await invoke('jsonschema_coverage', { dataFiles: ['good.json', '../outside/secret.json'], schemaFile: 'schema.json' });
    assert.match(list.text, /"dataFiles"/);
  });

  test('symlinks are compared as real paths', async function () {
    if (!tree.symlinks) { this.skip(); }
    const invoke = createInvoker(nodeIo(tree.root));
    const file = await invoke('jsonschema_lint', { schemaFile: 'link.json' });
    assert.strictEqual(file.isError, true);
    assert.match(file.text, /"schemaFile" \(link\.json\) resolves outside/);
    const dir = await invoke('jsonschema_lint', { schemaFile: 'linkdir/secret.json' });
    assert.strictEqual(dir.isError, true);
  });

  test('a $ref leading out of the root is not read', async () => {
    const invoke = createInvoker(nodeIo(tree.root));
    const r = await invoke('jsonschema_bundle', { schemaFile: 'escapes.json' });
    assert.strictEqual(r.isError, true);
    assert.doesNotMatch(r.text, /secret"/);
  });

  test('[F17-FR-17] lint does not call a file outside the roots missing, and still reports one that is', async () => {
    fs.writeFileSync(path.join(tree.root, 'gone.json'), JSON.stringify({ $ref: './nowhere.json' }));
    const invoke = createInvoker(nodeIo(tree.root));
    const escapes = await invoke('jsonschema_lint', { schemaFile: 'escapes.json' });
    assert.strictEqual(escapes.isError, false, escapes.text);
    assert.doesNotMatch(escapes.text, /no-unresolved-ref/);
    const gone = await invoke('jsonschema_lint', { schemaFile: 'gone.json' });
    assert.match(gone.text, /no-unresolved-ref/);
  });

  test('--root names the roots; a file in any of them is admitted', async () => {
    const invoke = createInvoker(nodeIo(tree.base), { roots: [tree.root, tree.other] });
    const ok = await invoke('jsonschema_validate', { dataFile: path.join(tree.other, 'data.json'), schemaFile: 'schema.json' });
    assert.strictEqual(ok.isError, false, ok.text);
    const refused = await invoke('jsonschema_lint', { schemaFile: path.join(tree.outside, 'secret.json') });
    assert.match(refused.text, /outside every one of the server's roots/);
  });

  test('a relative argument resolves against the working directory when it is inside a root', async () => {
    // cwd = base, which is a root but not the first: `root/…` must not be read as `other/root/…`.
    const invoke = createInvoker(nodeIo(tree.base), { roots: [tree.other, tree.base] });
    const ok = await invoke('jsonschema_validate', { dataFile: 'root/good.json', schemaFile: 'root/schema.json' });
    assert.strictEqual(ok.isError, false, ok.text);
    // cwd outside every root: relative arguments resolve against the first root.
    const first = createInvoker(nodeIo(tree.outside), { roots: [tree.root] });
    const r = await first('jsonschema_validate', { dataFile: 'good.json', schemaFile: 'schema.json' });
    assert.strictEqual(r.isError, false, r.text);
  });

  test('parseMcpArgs reads --root (repeatable) and --no-network', () => {
    assert.deepStrictEqual(parseMcpArgs([], '/w'), { roots: ['/w'], noNetwork: false });
    assert.deepStrictEqual(
      parseMcpArgs(['--root', 'a', '--root=/b', '--no-network'], '/w'),
      { roots: [path.resolve('/w', 'a'), path.resolve('/b')], noNetwork: true },
    );
    assert.deepStrictEqual(parseMcpArgs(['--allow-network'], '/w'), { error: 'Unknown option for mcp: --allow-network' });
    assert.deepStrictEqual(parseMcpArgs(['--root'], '/w'), { error: '--root requires a directory.' });
    assert.deepStrictEqual(parseMcpArgs(['--root', '--no-network'], '/w'), { error: '--root requires a directory.' }, 'an option is not a directory');
    assert.deepStrictEqual(parseMcpArgs(['--root='], '/w'), { error: '--root requires a directory.' });
    assert.deepStrictEqual(parseMcpArgs(['--roots', 'x'], '/w'), { error: 'Unknown option for mcp: --roots' });
  });
});

suite('[F33-FR-21] jstk mcp — no network with --no-network', () => {
  let tree: ReturnType<typeof makeTree>;
  setup(() => { tree = makeTree(); });
  teardown(() => { fs.rmSync(tree.base, { recursive: true, force: true }); });

  test('a schema URL is a tool error, and nothing is fetched', async () => {
    const fetched: string[] = [];
    const invoke = createInvoker(nodeIo(tree.root, fetched), { noNetwork: true });
    const r = await invoke('jsonschema_validate', { dataFile: 'good.json', schemaFile: 'https://example.test/s.json' });
    assert.strictEqual(r.isError, true);
    assert.match(r.text, /--no-network/);
    assert.deepStrictEqual(fetched, []);
  });

  test('a remote $ref is reported as unresolved', async () => {
    const fetched: string[] = [];
    const invoke = createInvoker(nodeIo(tree.root, fetched), { noNetwork: true });
    const r = await invoke('jsonschema_validate', { dataFile: 'good.json', schemaFile: 'remote-ref.json' });
    assert.strictEqual(r.isError, true);
    assert.match(r.text, /example\.test/);
    assert.deepStrictEqual(fetched, []);
  });

  test('without --no-network the URL is fetched, as jstk validate does', async () => {
    const fetched: string[] = [];
    const invoke = createInvoker(nodeIo(tree.root, fetched));
    const r = await invoke('jsonschema_validate', { dataFile: 'good.json', schemaFile: 'https://example.test/s.json' });
    assert.strictEqual(r.isError, false, r.text);
    assert.deepStrictEqual(fetched, ['https://example.test/s.json']);
  });
});

suite('[F33-FR-22] language-model tools — every workspace folder, real paths', () => {
  let tree: ReturnType<typeof makeTree>;
  setup(() => { tree = makeTree(); vscodeMock.resetAll(); });
  teardown(() => {
    fs.rmSync(tree.base, { recursive: true, force: true });
    vscodeMock.workspace.workspaceFolders = undefined;
  });

  test('a file in any folder is admitted; a relative argument resolves against the first', async () => {
    const { io, scope } = createWorkspaceIo([tree.root, tree.other]);
    const r = await invokeAgentTool('jsonschema_validate', { dataFile: path.join(tree.other, 'data.json'), schemaFile: 'schema.json' }, io, scope);
    assert.strictEqual(r.isError, false, r.text);
    const outside = await invokeAgentTool('jsonschema_lint', { schemaFile: path.join(tree.outside, 'secret.json') }, io, scope);
    assert.strictEqual(outside.isError, true);
    assert.match(outside.text, /resolves outside the workspace/);
  });

  test('a symlink inside a folder that points outside the workspace is refused', async function () {
    if (!tree.symlinks) { this.skip(); }
    const { io, scope } = createWorkspaceIo([tree.root, tree.other]);
    const r = await invokeAgentTool('jsonschema_lint', { schemaFile: 'link.json' }, io, scope);
    assert.strictEqual(r.isError, true);
    assert.throws(() => io.readFile(path.join(tree.root, 'link.json')), /Refusing to read outside the workspace/);
    assert.deepStrictEqual(io.walk(path.join(tree.root, 'linkdir')), []);
  });

  test('the registered tools see every workspace folder', async () => {
    vscodeMock.workspace.workspaceFolders = [
      { uri: { fsPath: tree.root }, name: 'root', index: 0 },
      { uri: { fsPath: tree.other }, name: 'other', index: 1 },
    ];
    vscodeMock.lm.registerTool.returns({ dispose: () => undefined });
    registerLanguageModelTools({ subscriptions: [] } as never);
    const call = vscodeMock.lm.registerTool.getCalls().find((c) => c.args[0] === 'jsonschema_validate');
    assert.ok(call, 'jsonschema_validate is registered');
    const result = await call.args[1].invoke({ input: { dataFile: path.join(tree.other, 'data.json'), schemaFile: 'schema.json' } });
    assert.match(JSON.stringify(result), /\\"valid\\": true/);
  });
});
