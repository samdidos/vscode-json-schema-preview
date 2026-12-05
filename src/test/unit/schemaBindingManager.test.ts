import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from '../mocks/vscode';
import { setConfig, getStoredConfig, statusBarItem } from '../mocks/vscode';

const { SchemaBindingManager, INLINE_SCOPE } = require('../../editor/SchemaBindingManager');
const { normalise, matchesFile, dropPattern } = require('../../core/bindingPatterns');

// ─── URL token stripping — integration via bindToCurrentFile ─────────────────

suite('SchemaBindingManager — embedded GitHub token stripping', () => {
  setup(() => vscode.resetAll());

  test('strips ?token= from raw GitHub URLs and still binds', async () => {
    const urlWithToken =
      'https://raw.githubusercontent.com/org/private-repo/main/schema.json?token=GHSAT0ABCDEF';
    const expectedUrl =
      'https://raw.githubusercontent.com/org/private-repo/main/schema.json';

    vscode.window.activeTextEditor = { document: makeDoc('json') };
    vscode.workspace.getWorkspaceFolder.returns({ uri: { fsPath: '/ws' } });
    vscode.workspace.findFiles.resolves([]);
    vscode.workspace.asRelativePath.callsFake(() => 'data.json');

    // First showQuickPick: pick "Enter URL…"
    // Second showQuickPick: pick Workspace scope
    vscode.window.showQuickPick
      .onFirstCall().callsFake(async (items: any[]) => items.find((i: any) => i.isUrl))
      .onSecondCall().callsFake(async (items: any[]) => items.find((i: any) => i.target === vscode.ConfigurationTarget.WorkspaceFolder));

    // showInputBox returns the URL with an embedded token
    vscode.window.showInputBox.resolves(urlWithToken);

    const mgr = new SchemaBindingManager(makeContext());
    await mgr.bindToCurrentFile();

    const stored = getStoredConfig('json', 'schemas') as any[];
    assert.ok(Array.isArray(stored), 'schema entry was written');
    const entry = stored.find((s: any) => s.fileMatch?.includes('data.json'));
    assert.ok(entry, 'entry matches the bound file');
    assert.strictEqual(entry.url, expectedUrl, 'token was stripped from stored URL');
    // The warning was shown to the user
    assert.ok(vscode.window.showWarningMessage.calledOnce, 'user was warned about the token');
  });

  test('does not modify URLs without an embedded token', async () => {
    const url = 'https://json.schemastore.org/package.json';

    vscode.window.activeTextEditor = { document: makeDoc('json') };
    vscode.workspace.getWorkspaceFolder.returns({ uri: { fsPath: '/ws' } });
    vscode.workspace.findFiles.resolves([]);
    vscode.workspace.asRelativePath.callsFake(() => 'data.json');

    vscode.window.showQuickPick
      .onFirstCall().callsFake(async (items: any[]) => items.find((i: any) => i.isUrl))
      .onSecondCall().callsFake(async (items: any[]) => items.find((i: any) => i.target === vscode.ConfigurationTarget.WorkspaceFolder));

    vscode.window.showInputBox.resolves(url);

    const mgr = new SchemaBindingManager(makeContext());
    await mgr.bindToCurrentFile();

    const stored = getStoredConfig('json', 'schemas') as any[];
    const entry = stored?.find((s: any) => s.fileMatch?.includes('data.json'));
    assert.strictEqual(entry?.url, url, 'clean URL was stored unchanged');
    assert.ok(!vscode.window.showWarningMessage.called, 'no warning for clean URL');
  });
});

// ─── Pure utility functions ────────────────────────────────────────────────────

suite('normalise()', () => {
  test('strips leading ./', () => assert.strictEqual(normalise('./foo.json'), 'foo.json'));
  test('leaves plain path unchanged', () => assert.strictEqual(normalise('foo.json'), 'foo.json'));
  test('leaves nested path unchanged', () => assert.strictEqual(normalise('a/b.json'), 'a/b.json'));
  test('strips only first ./', () => assert.strictEqual(normalise('./a/b.json'), 'a/b.json'));
  test('empty string', () => assert.strictEqual(normalise(''), ''));
});

suite('matchesFile()', () => {
  test('exact match', () => assert.ok(matchesFile(['data.json'], 'data.json')));
  test('pattern has ./', () => assert.ok(matchesFile(['./data.json'], 'data.json')));
  test('file has ./', () => assert.ok(matchesFile(['data.json'], './data.json')));
  test('both have ./', () => assert.ok(matchesFile(['./data.json'], './data.json')));
  test('no match', () => assert.ok(!matchesFile(['other.json'], 'data.json')));
  test('empty array', () => assert.ok(!matchesFile([], 'data.json')));
  test('matches one of many', () => assert.ok(matchesFile(['a.json', 'data.json'], 'data.json')));
});

suite('dropPattern()', () => {
  test('removes single string → undefined', () => assert.strictEqual(dropPattern('x.json', 'x.json'), undefined));
  test('./x matches x → undefined', () => assert.strictEqual(dropPattern('./x.json', 'x.json'), undefined));
  test('no match → returns original string', () => assert.strictEqual(dropPattern('a.json', 'x.json'), 'a.json'));
  test('removes from array, one left → string', () => assert.strictEqual(dropPattern(['x.json', 'b.json'], 'x.json'), 'b.json'));
  test('removes from array, many left → array', () => assert.deepStrictEqual(dropPattern(['a.json', 'x.json', 'c.json'], 'x.json'), ['a.json', 'c.json']));
  test('removes all from array → undefined', () => assert.strictEqual(dropPattern(['x.json'], 'x.json'), undefined));
  test('no match in array → original array', () => assert.deepStrictEqual(dropPattern(['a.json', 'b.json'], 'x.json'), ['a.json', 'b.json']));
});

// ─── SchemaBindingManager class ────────────────────────────────────────────────

function makeContext(initialState: Record<string, any> = {}) {
  const store: Record<string, any> = { ...initialState };
  return {
    subscriptions: [] as any[],
    workspaceState: {
      get:    (key: string, def?: any) => (key in store ? store[key] : def),
      update: (key: string, val: any) => { store[key] = val; return Promise.resolve(); },
    },
  };
}

function makeDoc(languageId: string, fsPath = '/ws/data.json', text = '') {
  return {
    languageId,
    uri: { fsPath },
    getText: () => text,
    // Mirrors vscode.TextDocument.positionAt closely enough for the mock
    // WorkspaceEdit ranges built in SchemaBindingManager's inline-write path.
    positionAt: (offset: number) => {
      const before = text.slice(0, offset);
      const lines = before.split('\n');
      return { line: lines.length - 1, character: lines[lines.length - 1].length };
    },
  };
}

/** Reconstructs the text produced by applying a mock vscode.WorkspaceEdit's
 *  recorded replace() ops back onto the original string, so inline-binding
 *  tests can assert on the actual resulting file content. */
function applyMockEdit(text: string, edit: { edits: { range: any; newText: string }[] }): string {
  function offsetOf(line: number, character: number): number {
    const lines = text.split('\n');
    let offset = 0;
    for (let i = 0; i < line; i++) {offset += lines[i].length + 1;}
    return offset + character;
  }
  const ops = edit.edits
    .map(e => ({
      start: offsetOf(e.range.startLine, e.range.startChar),
      end: offsetOf(e.range.endLine, e.range.endChar),
      newText: e.newText,
    }))
    .sort((a, b) => b.start - a.start);
  let result = text;
  for (const op of ops) {result = result.slice(0, op.start) + op.newText + result.slice(op.end);}
  return result;
}

suite('SchemaBindingManager — constructor & status bar', () => {
  setup(() => vscode.resetAll());

  test('sets status bar command', () => {
    new SchemaBindingManager(makeContext());
    assert.strictEqual(statusBarItem.command, 'jsonschema.bindToCurrentFile');
  });

  test('[F04-FR-16] names the entry so it is identifiable in the status bar hide menu', () => {
    new SchemaBindingManager(makeContext());
    assert.strictEqual(statusBarItem.name, 'JSON Schema Binding');
  });

  test('[F04-FR-16] creates the entry with an explicit, stable id', () => {
    new SchemaBindingManager(makeContext());
    assert.ok(
      vscode.window.createStatusBarItem.calledWith(
        'jsonschema.binding', vscode.StatusBarAlignment.Right, 2,
      ),
    );
  });

  test('pushes subscriptions into context', () => {
    const ctx = makeContext();
    new SchemaBindingManager(ctx);
    assert.ok(ctx.subscriptions.length > 0);
  });

  test('hides status bar when no active editor on startup', () => {
    new SchemaBindingManager(makeContext());
    assert.ok(statusBarItem.hide.calledOnce);
  });
});

suite('SchemaBindingManager — refresh via editor change', () => {
  setup(() => vscode.resetAll());

  function triggerEditorChange(editor: any) {
    new SchemaBindingManager(makeContext());
    statusBarItem.show.resetHistory();
    statusBarItem.hide.resetHistory();
    const cb = vscode.window.onDidChangeActiveTextEditor.lastCall.args[0];
    cb(editor);
  }

  test('hides for undefined editor', () => {
    triggerEditorChange(undefined);
    assert.ok(statusBarItem.hide.calledOnce);
  });

  test('hides for non-JSON/YAML language', () => {
    triggerEditorChange({ document: makeDoc('typescript') });
    assert.ok(statusBarItem.hide.calledOnce);
  });

  test('[F04-FR-05][F04-FR-07] shows "unbound" when JSON file has no binding', () => {
    setConfig('json', 'schemas', []);
    setConfig('yaml', 'schemas', {});
    vscode.workspace.asRelativePath.callsFake(() => 'data.json');
    triggerEditorChange({ document: makeDoc('json') });
    assert.ok(statusBarItem.show.calledOnce);
    assert.ok(statusBarItem.text.includes('unbound'));
  });

  test('shows "unbound" when YAML file has no binding', () => {
    setConfig('json', 'schemas', []);
    setConfig('yaml', 'schemas', {});
    vscode.workspace.asRelativePath.callsFake(() => 'data.yaml');
    triggerEditorChange({ document: makeDoc('yaml') });
    assert.ok(statusBarItem.show.calledOnce);
    assert.ok(statusBarItem.text.includes('unbound'));
  });

  test('[F04-FR-06] shows schema name when JSON binding exists', () => {
    setConfig('json', 'schemas', [{ url: './myschema.json', fileMatch: ['data.json'] }]);
    vscode.workspace.asRelativePath.callsFake(() => 'data.json');
    triggerEditorChange({ document: makeDoc('json') });
    assert.ok(statusBarItem.show.calledOnce);
    assert.ok(statusBarItem.text.includes('myschema'));
  });

  test('[F04-FR-06] bounds the whole label at 20 characters, keeping the full name in the tooltip', () => {
    const longName = 'a-really-long-schema-name-that-exceeds-the-limit.schema.json';
    setConfig('json', 'schemas', [{ url: `./${longName}`, fileMatch: ['data.json'] }]);
    vscode.workspace.asRelativePath.callsFake(() => 'data.json');
    triggerEditorChange({ document: makeDoc('json') });
    // The codicon is a glyph, not characters the user counts.
    const visible = (statusBarItem.text as string).replace(/^\$\([a-z-]+\)\s*/, '');
    assert.ok(visible.length <= 20, `label is ${visible.length} chars: ${visible}`);
    assert.ok(visible.includes('…'), 'a name this long must be elided');
    assert.ok(!statusBarItem.text.includes(longName), 'label should not contain the full name');
    // Middle-truncated: the head identifies the file, and the shared
    // `.schema.json` is dropped rather than spending 12 of the 20 characters.
    assert.ok(visible.startsWith('a-really'), `head should survive, got ${visible}`);
    assert.ok(!visible.includes('.schema.json'), 'the shared extension is not worth the budget');
    assert.ok((statusBarItem.tooltip as string).includes(longName), 'tooltip should keep the full name');
  });

  test('[F04-FR-06] drops the "Schema: " prefix on a bound state but keeps it when unbound', () => {
    setConfig('json', 'schemas', [{ url: './myschema.json', fileMatch: ['data.json'] }]);
    vscode.workspace.asRelativePath.callsFake(() => 'data.json');
    triggerEditorChange({ document: makeDoc('json') });
    assert.ok(!statusBarItem.text.includes('Schema:'), 'the icon and tooltip already say this');

    setConfig('json', 'schemas', []);
    triggerEditorChange({ document: makeDoc('json') });
    // Nothing for the icon to be *about* here, so the word stays.
    assert.ok(statusBarItem.text.includes('Schema: unbound'));
  });

  test('shows schema name when YAML binding exists', () => {
    setConfig('yaml', 'schemas', { './myschema.json': 'data.yaml' });
    vscode.workspace.asRelativePath.callsFake(() => 'data.yaml');
    triggerEditorChange({ document: makeDoc('yaml') });
    assert.ok(statusBarItem.show.calledOnce);
    assert.ok(statusBarItem.text.includes('myschema'));
  });

  test('shows schema name for YAML array pattern', () => {
    setConfig('yaml', 'schemas', { './myschema.json': ['data.yaml', 'other.yaml'] });
    vscode.workspace.asRelativePath.callsFake(() => 'data.yaml');
    triggerEditorChange({ document: makeDoc('yaml') });
    assert.ok(statusBarItem.show.calledOnce);
    assert.ok(statusBarItem.text.includes('myschema'));
  });
});

suite('SchemaBindingManager — configuration change refresh', () => {
  setup(() => vscode.resetAll());

  test('refreshes when json.schemas changes', () => {
    new SchemaBindingManager(makeContext());
    statusBarItem.hide.resetHistory();
    const cb = vscode.workspace.onDidChangeConfiguration.lastCall.args[0];
    cb({ affectsConfiguration: (s: string) => s === 'json.schemas' });
    assert.ok(statusBarItem.hide.calledOnce); // no active editor → hide
  });

  test('does not refresh for unrelated config changes', () => {
    new SchemaBindingManager(makeContext());
    statusBarItem.hide.resetHistory();
    const cb = vscode.workspace.onDidChangeConfiguration.lastCall.args[0];
    cb({ affectsConfiguration: () => false });
    assert.ok(statusBarItem.hide.notCalled);
  });
});

suite('SchemaBindingManager — bindToCurrentFile()', () => {
  setup(() => vscode.resetAll());

  test('shows info message when no active editor', async () => {
    vscode.window.activeTextEditor = undefined;
    const mgr = new SchemaBindingManager(makeContext());
    await mgr.bindToCurrentFile();
    assert.ok(vscode.window.showInformationMessage.calledOnce);
  });

  test('shows info message when active file is not JSON/YAML', async () => {
    vscode.window.activeTextEditor = { document: makeDoc('typescript') };
    const mgr = new SchemaBindingManager(makeContext());
    await mgr.bindToCurrentFile();
    assert.ok(vscode.window.showInformationMessage.calledOnce);
  });

  test('still shows picker when file has no workspace folder', async () => {
    vscode.window.activeTextEditor = { document: makeDoc('json') };
    vscode.workspace.getWorkspaceFolder.returns(undefined);
    const mgr = new SchemaBindingManager(makeContext());
    await mgr.bindToCurrentFile();
    // User-scoped binding is still available, so picker must be shown
    assert.ok(vscode.window.showQuickPick.calledOnce);
  });

  test('shows picker with URL/Browse options when no schemas are found', async () => {
    vscode.window.activeTextEditor = { document: makeDoc('json') };
    vscode.workspace.getWorkspaceFolder.returns({ uri: { fsPath: '/ws' } });
    vscode.workspace.findFiles.resolves([]);
    const mgr = new SchemaBindingManager(makeContext());
    await mgr.bindToCurrentFile();
    assert.ok(vscode.window.showQuickPick.calledOnce);
  });

  test('does nothing when user cancels picker', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-'));
    const schema = path.join(tmp, 'schema.json');
    fs.writeFileSync(schema, JSON.stringify({ $schema: 'http://json-schema.org/draft-07/schema#' }));
    try {
      vscode.window.activeTextEditor = { document: makeDoc('json') };
      vscode.workspace.getWorkspaceFolder.returns({ uri: { fsPath: tmp } });
      vscode.workspace.findFiles.resolves([{ fsPath: schema }]);
      vscode.workspace.asRelativePath.callsFake((u: any) => path.basename(typeof u === 'string' ? u : u.fsPath));
      vscode.window.showQuickPick.resolves(undefined); // user cancelled
      const mgr = new SchemaBindingManager(makeContext());
      await mgr.bindToCurrentFile();
      assert.strictEqual(getStoredConfig('json', 'schemas'), undefined);
    } finally {
      fs.unlinkSync(schema);
      fs.rmdirSync(tmp);
    }
  });

  test('[F04-FR-01][F04-FR-03] adds JSON binding when user picks schema', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-'));
    const schema = path.join(tmp, 'schema.json');
    fs.writeFileSync(schema, JSON.stringify({ $schema: 'http://json-schema.org/draft-07/schema#' }));
    try {
      vscode.window.activeTextEditor = { document: makeDoc('json', path.join(tmp, 'data.json')) };
      vscode.workspace.getWorkspaceFolder.returns({ uri: { fsPath: tmp } });
      vscode.workspace.findFiles.resolves([{ fsPath: schema }]);
      vscode.workspace.asRelativePath.callsFake((u: any) => path.basename(typeof u === 'string' ? u : u.fsPath));
      // First call: pick the schema item; second call: pick a scope (Workspace)
      vscode.window.showQuickPick
        .onFirstCall().callsFake(async (items: any[]) => items.find((i: any) => i.uri))
        .onSecondCall().callsFake(async (items: any[]) => items.find((i: any) => i.target === vscode.ConfigurationTarget.WorkspaceFolder));
      const mgr = new SchemaBindingManager(makeContext());
      await mgr.bindToCurrentFile();
      const stored = getStoredConfig('json', 'schemas') as any[];
      assert.ok(Array.isArray(stored));
      assert.ok(stored.some((s: any) => s.fileMatch?.includes('data.json')));
    } finally {
      fs.unlinkSync(schema);
      fs.rmdirSync(tmp);
    }
  });

  test('[F04-FR-04] adds YAML binding when user picks schema', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-'));
    const schema = path.join(tmp, 'schema.json');
    fs.writeFileSync(schema, JSON.stringify({ $schema: 'http://json-schema.org/draft-07/schema#' }));
    try {
      vscode.window.activeTextEditor = { document: makeDoc('yaml', path.join(tmp, 'data.yaml')) };
      vscode.workspace.getWorkspaceFolder.returns({ uri: { fsPath: tmp } });
      vscode.workspace.findFiles.resolves([{ fsPath: schema }]);
      vscode.workspace.asRelativePath.callsFake((u: any) => path.basename(typeof u === 'string' ? u : u.fsPath));
      vscode.window.showQuickPick
        .onFirstCall().callsFake(async (items: any[]) => items.find((i: any) => i.uri))
        .onSecondCall().callsFake(async (items: any[]) => items.find((i: any) => i.target === vscode.ConfigurationTarget.WorkspaceFolder));
      const mgr = new SchemaBindingManager(makeContext());
      await mgr.bindToCurrentFile();
      const stored = getStoredConfig('yaml', 'schemas') as any;
      assert.ok(stored && typeof stored === 'object');
    } finally {
      fs.unlinkSync(schema);
      fs.rmdirSync(tmp);
    }
  });

  test('removes JSON binding when user picks "Remove"', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-'));
    const schema = path.join(tmp, 'schema.json');
    fs.writeFileSync(schema, JSON.stringify({ $schema: 'http://json-schema.org/draft-07/schema#' }));
    try {
      setConfig('json', 'schemas', [{ url: './schema.json', fileMatch: ['data.json'] }]);
      vscode.window.activeTextEditor = { document: makeDoc('json', path.join(tmp, 'data.json')) };
      vscode.workspace.getWorkspaceFolder.returns({ uri: { fsPath: tmp } });
      vscode.workspace.findFiles.resolves([{ fsPath: schema }]);
      vscode.workspace.asRelativePath.callsFake(() => 'data.json');
      // First call: pick the Remove item; second call: pick scope for the remove
      vscode.window.showQuickPick
        .onFirstCall().callsFake(async (items: any[]) => items.find((i: any) => i.isRemove))
        .onSecondCall().callsFake(async (items: any[]) => items.find((i: any) => i.target === vscode.ConfigurationTarget.WorkspaceFolder));
      const mgr = new SchemaBindingManager(makeContext());
      await mgr.bindToCurrentFile();
      const stored = getStoredConfig('json', 'schemas') as any[];
      assert.ok(!stored?.some((s: any) => s.fileMatch?.includes('data.json')));
    } finally {
      fs.unlinkSync(schema);
      fs.rmdirSync(tmp);
    }
  });

  test('removes YAML binding when user picks "Remove"', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-'));
    const schema = path.join(tmp, 'schema.json');
    fs.writeFileSync(schema, JSON.stringify({ $schema: 'http://json-schema.org/draft-07/schema#' }));
    try {
      setConfig('yaml', 'schemas', { './schema.json': 'data.yaml' });
      vscode.window.activeTextEditor = { document: makeDoc('yaml', path.join(tmp, 'data.yaml')) };
      vscode.workspace.getWorkspaceFolder.returns({ uri: { fsPath: tmp } });
      vscode.workspace.findFiles.resolves([{ fsPath: schema }]);
      vscode.workspace.asRelativePath.callsFake(() => 'data.yaml');
      vscode.window.showQuickPick
        .onFirstCall().callsFake(async (items: any[]) => items.find((i: any) => i.isRemove))
        .onSecondCall().callsFake(async (items: any[]) => items.find((i: any) => i.target === vscode.ConfigurationTarget.WorkspaceFolder));
      const mgr = new SchemaBindingManager(makeContext());
      await mgr.bindToCurrentFile();
      const stored = getStoredConfig('yaml', 'schemas') as any;
      assert.ok(!stored || !Object.values(stored).some((v: any) =>
        (Array.isArray(v) ? v : [v]).includes('data.yaml')
      ));
    } finally {
      fs.unlinkSync(schema);
      fs.rmdirSync(tmp);
    }
  });

  test('opens workspace settings after adding JSON binding', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-'));
    const schema = path.join(tmp, 'schema.json');
    fs.writeFileSync(schema, JSON.stringify({ $schema: 'http://json-schema.org/draft-07/schema#' }));
    try {
      vscode.window.activeTextEditor = { document: makeDoc('json', path.join(tmp, 'data.json')) };
      vscode.workspace.getWorkspaceFolder.returns({ uri: { fsPath: tmp } });
      vscode.workspace.findFiles.resolves([{ fsPath: schema }]);
      vscode.workspace.asRelativePath.callsFake((u: any) => path.basename(typeof u === 'string' ? u : u.fsPath));
      vscode.window.showQuickPick
        .onFirstCall().callsFake(async (items: any[]) => items.find((i: any) => i.uri))
        .onSecondCall().callsFake(async (items: any[]) => items.find((i: any) => i.target === vscode.ConfigurationTarget.WorkspaceFolder));
      vscode.window.showInformationMessage.resolves('Open Settings');
      const mgr = new SchemaBindingManager(makeContext());
      await mgr.bindToCurrentFile();
      assert.ok(
        vscode.commands.executeCommand.calledWith('workbench.action.openWorkspaceSettingsFile')
      );
    } finally {
      fs.unlinkSync(schema);
      fs.rmdirSync(tmp);
    }
  });

  test('[F16-FR-01] bind success notification offers Generate Sample, resolving the schema path', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-'));
    const schema = path.join(tmp, 'schema.json');
    fs.writeFileSync(schema, JSON.stringify({ $schema: 'http://json-schema.org/draft-07/schema#' }));
    try {
      vscode.window.activeTextEditor = { document: makeDoc('json', path.join(tmp, 'data.json')) };
      vscode.workspace.getWorkspaceFolder.returns({ uri: { fsPath: tmp } });
      vscode.workspace.findFiles.resolves([{ fsPath: schema }]);
      vscode.workspace.asRelativePath.callsFake((u: any) => path.basename(typeof u === 'string' ? u : u.fsPath));
      vscode.window.showQuickPick
        .onFirstCall().callsFake(async (items: any[]) => items.find((i: any) => i.uri))
        .onSecondCall().callsFake(async (items: any[]) => items.find((i: any) => i.target === vscode.ConfigurationTarget.WorkspaceFolder));
      vscode.window.showInformationMessage.resolves('Generate Sample');
      const mgr = new SchemaBindingManager(makeContext());
      await mgr.bindToCurrentFile();
      assert.ok(vscode.commands.executeCommand.calledWith('jsonschema.generateSampleData', schema));
    } finally {
      fs.unlinkSync(schema);
      fs.rmdirSync(tmp);
    }
  });

  test('[F18-FR-01] bind success notification offers Generate Types, resolving the schema path', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-'));
    const schema = path.join(tmp, 'schema.json');
    fs.writeFileSync(schema, JSON.stringify({ $schema: 'http://json-schema.org/draft-07/schema#' }));
    try {
      vscode.window.activeTextEditor = { document: makeDoc('json', path.join(tmp, 'data.json')) };
      vscode.workspace.getWorkspaceFolder.returns({ uri: { fsPath: tmp } });
      vscode.workspace.findFiles.resolves([{ fsPath: schema }]);
      vscode.workspace.asRelativePath.callsFake((u: any) => path.basename(typeof u === 'string' ? u : u.fsPath));
      vscode.window.showQuickPick
        .onFirstCall().callsFake(async (items: any[]) => items.find((i: any) => i.uri))
        .onSecondCall().callsFake(async (items: any[]) => items.find((i: any) => i.target === vscode.ConfigurationTarget.WorkspaceFolder));
      vscode.window.showInformationMessage.resolves('Generate Types');
      const mgr = new SchemaBindingManager(makeContext());
      await mgr.bindToCurrentFile();
      // Both generate actions and Open Settings are offered on the notification
      const call = vscode.window.showInformationMessage.getCalls()
        .find((c: any) => typeof c.args[0] === 'string' && c.args[0].startsWith('Schema bound:'));
      assert.ok(call, 'success notification shown');
      assert.deepStrictEqual(call!.args.slice(1), ['Generate Sample', 'Generate Types', 'Open Settings']);
      assert.ok(vscode.commands.executeCommand.calledWith('jsonschema.generateTypes', schema));
    } finally {
      fs.unlinkSync(schema);
      fs.rmdirSync(tmp);
    }
  });

  test('opens workspace settings after removing JSON binding', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-'));
    const schema = path.join(tmp, 'schema.json');
    fs.writeFileSync(schema, JSON.stringify({ $schema: 'http://json-schema.org/draft-07/schema#' }));
    try {
      setConfig('json', 'schemas', [{ url: './schema.json', fileMatch: ['data.json'] }]);
      vscode.window.activeTextEditor = { document: makeDoc('json', path.join(tmp, 'data.json')) };
      vscode.workspace.getWorkspaceFolder.returns({ uri: { fsPath: tmp } });
      vscode.workspace.findFiles.resolves([{ fsPath: schema }]);
      vscode.workspace.asRelativePath.callsFake(() => 'data.json');
      vscode.window.showQuickPick
        .onFirstCall().callsFake(async (items: any[]) => items.find((i: any) => i.isRemove))
        .onSecondCall().callsFake(async (items: any[]) => items.find((i: any) => i.target === vscode.ConfigurationTarget.WorkspaceFolder));
      vscode.window.showInformationMessage.resolves('Open Settings');
      const mgr = new SchemaBindingManager(makeContext());
      await mgr.bindToCurrentFile();
      assert.ok(
        vscode.commands.executeCommand.calledWith('workbench.action.openWorkspaceSettingsFile')
      );
    } finally {
      fs.unlinkSync(schema);
      fs.rmdirSync(tmp);
    }
  });

  test('skips unreadable files in schema discovery', async () => {
    vscode.window.activeTextEditor = { document: makeDoc('json') };
    vscode.workspace.getWorkspaceFolder.returns({ uri: { fsPath: '/ws' } });
    // A URI that fs.readFileSync will fail on — should be silently skipped
    vscode.workspace.findFiles.resolves([{ fsPath: '/nonexistent-xyz/schema.json' }]);
    const mgr = new SchemaBindingManager(makeContext());
    await mgr.bindToCurrentFile();
    // Picker still shows (with URL / Browse options) — no crash, no error message
    assert.ok(vscode.window.showQuickPick.calledOnce);
    assert.ok(!vscode.window.showErrorMessage.called);
  });

  test('[F04-FR-02] adds JSON binding with WorkspaceFolder (local project) scope', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-'));
    const schema = path.join(tmp, 'schema.json');
    fs.writeFileSync(schema, JSON.stringify({ $schema: 'http://json-schema.org/draft-07/schema#' }));
    try {
      vscode.window.activeTextEditor = { document: makeDoc('json', path.join(tmp, 'data.json')) };
      vscode.workspace.getWorkspaceFolder.returns({ uri: { fsPath: tmp, toString: () => `file://${tmp}` } });
      vscode.workspace.findFiles.resolves([{ fsPath: schema }]);
      vscode.workspace.asRelativePath.callsFake((u: any) => path.basename(typeof u === 'string' ? u : u.fsPath));
      vscode.window.showQuickPick
        .onFirstCall().callsFake(async (items: any[]) => items.find((i: any) => i.uri))
        .onSecondCall().callsFake(async (items: any[]) => items.find((i: any) => i.target === vscode.ConfigurationTarget.WorkspaceFolder));
      const mgr = new SchemaBindingManager(makeContext());
      await mgr.bindToCurrentFile();
      const stored = getStoredConfig('json', 'schemas') as any[];
      assert.ok(Array.isArray(stored));
      assert.ok(stored.some((s: any) => s.fileMatch?.includes('data.json')));
    } finally {
      fs.unlinkSync(schema);
      fs.rmdirSync(tmp);
    }
  });

  test('replaces existing YAML binding when re-binding the same file', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-'));
    const oldSchema = path.join(tmp, 'old-schema.json');
    const newSchema = path.join(tmp, 'new-schema.json');
    fs.writeFileSync(oldSchema, JSON.stringify({ $schema: 'http://json-schema.org/draft-07/schema#' }));
    fs.writeFileSync(newSchema, JSON.stringify({ $schema: 'http://json-schema.org/draft-07/schema#' }));
    try {
      // Pre-seed an existing binding for data.yaml → old-schema.json
      setConfig('yaml', 'schemas', { 'old-schema.json': 'data.yaml' });
      vscode.window.activeTextEditor = { document: makeDoc('yaml', path.join(tmp, 'data.yaml')) };
      vscode.workspace.getWorkspaceFolder.returns({ uri: { fsPath: tmp } });
      vscode.workspace.findFiles.resolves([{ fsPath: newSchema }]);
      vscode.workspace.asRelativePath.callsFake((u: any) => path.basename(typeof u === 'string' ? u : u.fsPath));
      vscode.window.showQuickPick
        .onFirstCall().callsFake(async (items: any[]) => items.find((i: any) => i.uri && (i.uri as any).fsPath === newSchema))
        .onSecondCall().callsFake(async (items: any[]) => items.find((i: any) => i.target === vscode.ConfigurationTarget.WorkspaceFolder));
      const mgr = new SchemaBindingManager(makeContext());
      await mgr.bindToCurrentFile();
      const stored = getStoredConfig('yaml', 'schemas') as any;
      // Old binding is gone, new binding is present
      assert.ok(!stored || !Object.keys(stored).some((k: string) => k === 'old-schema.json'));
      assert.ok(stored && Object.keys(stored).some((k: string) => k.includes('new-schema.json')));
    } finally {
      fs.unlinkSync(oldSchema);
      fs.unlinkSync(newSchema);
      fs.rmdirSync(tmp);
    }
  });

});

// ─── Local schema-path resolution by scope [Bug: workspace-file path] ─────────

suite('SchemaBindingManager — local schema path resolution by scope', () => {
  setup(() => vscode.resetAll());

  function setUpWorkspaceSchemaPick(tmp: string, schema: string) {
    vscode.workspace.getWorkspaceFolder.returns({ uri: { fsPath: tmp } });
    vscode.workspace.findFiles.resolves([{ fsPath: schema }]);
    vscode.workspace.asRelativePath.callsFake((u: any) => path.basename(typeof u === 'string' ? u : u.fsPath));
    vscode.window.showQuickPick.onFirstCall().callsFake(async (items: any[]) => items.find((i: any) => i.uri));
  }

  test('[F04-FR-13] WorkspaceFolder scope stores a relative ./ path', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-'));
    const schema = path.join(tmp, 'schema.json');
    fs.writeFileSync(schema, JSON.stringify({ $schema: 'http://json-schema.org/draft-07/schema#' }));
    try {
      vscode.window.activeTextEditor = { document: makeDoc('json', path.join(tmp, 'data.json')) };
      setUpWorkspaceSchemaPick(tmp, schema);
      vscode.window.showQuickPick
        .onSecondCall().callsFake(async (items: any[]) => items.find((i: any) => i.target === vscode.ConfigurationTarget.WorkspaceFolder));
      const mgr = new SchemaBindingManager(makeContext());
      await mgr.bindToCurrentFile();
      const stored = getStoredConfig('json', 'schemas') as any[];
      const entry = stored.find((s: any) => s.fileMatch?.includes('data.json'));
      assert.strictEqual(entry.url, './schema.json');
    } finally {
      fs.unlinkSync(schema);
      fs.rmdirSync(tmp);
    }
  });

  test('[F04-FR-13] Workspace (.code-workspace) scope stores the absolute path, not a relative one', async () => {
    // Relative json.schemas/yaml.schemas urls are unreliable once the setting
    // lives outside a single folder's own .vscode/settings.json — see
    // microsoft/vscode#156006 and #181187. Using the absolute path sidesteps
    // that VS Code core bug entirely.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-'));
    const schema = path.join(tmp, 'schema.json');
    fs.writeFileSync(schema, JSON.stringify({ $schema: 'http://json-schema.org/draft-07/schema#' }));
    try {
      vscode.window.activeTextEditor = { document: makeDoc('json', path.join(tmp, 'data.json')) };
      (vscode.workspace as any).workspaceFile = { fsPath: path.join(tmp, 'proj.code-workspace') };
      setUpWorkspaceSchemaPick(tmp, schema);
      vscode.window.showQuickPick
        .onSecondCall().callsFake(async (items: any[]) => items.find((i: any) => i.target === vscode.ConfigurationTarget.Workspace));
      const mgr = new SchemaBindingManager(makeContext());
      await mgr.bindToCurrentFile();
      const stored = getStoredConfig('json', 'schemas') as any[];
      const entry = stored.find((s: any) => s.fileMatch?.includes('data.json'));
      assert.strictEqual(entry.url, schema);
    } finally {
      fs.unlinkSync(schema);
      fs.rmdirSync(tmp);
    }
  });

  test('[F04-FR-13] Global (User) scope stores the absolute path — there is no folder to resolve a relative path against', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-'));
    const schema = path.join(tmp, 'schema.json');
    fs.writeFileSync(schema, JSON.stringify({ $schema: 'http://json-schema.org/draft-07/schema#' }));
    try {
      vscode.window.activeTextEditor = { document: makeDoc('json', path.join(tmp, 'data.json')) };
      setUpWorkspaceSchemaPick(tmp, schema);
      vscode.window.showQuickPick
        .onSecondCall().callsFake(async (items: any[]) => items.find((i: any) => i.target === vscode.ConfigurationTarget.Global));
      const mgr = new SchemaBindingManager(makeContext());
      await mgr.bindToCurrentFile();
      const stored = getStoredConfig('json', 'schemas') as any[];
      const entry = stored.find((s: any) => s.fileMatch?.includes('data.json'));
      assert.strictEqual(entry.url, schema);
    } finally {
      fs.unlinkSync(schema);
      fs.rmdirSync(tmp);
    }
  });

  test('[F04-FR-13] multi-root workspace: Workspace scope stores an absolute path for a schema in a different project folder, and fileMatch is folder-prefixed', async () => {
    // Two real, distinct project folders — the scenario the bug report actually
    // described ("workspace file with multiple projects coming from different
    // folders") — rather than the placeholder `[{}, {}]` arrays used elsewhere
    // just to flip the isMultiRoot boolean.
    const tmpA = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-projA-'));
    const tmpB = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-projB-'));
    const schema = path.join(tmpB, 'schema.json'); // lives in the *other* project
    fs.writeFileSync(schema, JSON.stringify({ $schema: 'http://json-schema.org/draft-07/schema#' }));
    try {
      const docPath = path.join(tmpA, 'data.json');
      vscode.window.activeTextEditor = { document: makeDoc('json', docPath) };
      (vscode.workspace as any).workspaceFile = { fsPath: path.join(os.tmpdir(), 'multi-root.code-workspace') };
      vscode.workspace.workspaceFolders = [
        { uri: { fsPath: tmpA }, name: 'projA' },
        { uri: { fsPath: tmpB }, name: 'projB' },
      ] as any;
      // Mirrors real VS Code: resolve whichever folder actually contains the path.
      vscode.workspace.getWorkspaceFolder.callsFake((u: any) => {
        const p = typeof u === 'string' ? u : u.fsPath;
        if (p.startsWith(tmpA)) {return { uri: { fsPath: tmpA }, name: 'projA' };}
        if (p.startsWith(tmpB)) {return { uri: { fsPath: tmpB }, name: 'projB' };}
        return undefined;
      });
      vscode.workspace.asRelativePath.callsFake((u: any, includeFolder?: boolean) => {
        const p = typeof u === 'string' ? u : u.fsPath;
        if (p.startsWith(tmpA)) {return includeFolder ? `projA/${path.relative(tmpA, p)}` : path.relative(tmpA, p);}
        if (p.startsWith(tmpB)) {return includeFolder ? `projB/${path.relative(tmpB, p)}` : path.relative(tmpB, p);}
        return p;
      });
      vscode.workspace.findFiles.resolves([{ fsPath: schema }]);
      vscode.window.showQuickPick
        .onFirstCall().callsFake(async (items: any[]) => items.find((i: any) => i.uri))
        .onSecondCall().callsFake(async (items: any[]) => items.find((i: any) => i.target === vscode.ConfigurationTarget.Workspace));
      const mgr = new SchemaBindingManager(makeContext());
      await mgr.bindToCurrentFile();
      const stored = getStoredConfig('json', 'schemas') as any[];
      const entry = stored.find((s: any) => s.fileMatch?.includes('projA/data.json'));
      assert.ok(entry, "fileMatch is folder-prefixed ('projA/data.json') for the doc's own folder in a multi-root workspace");
      assert.strictEqual(entry.url, schema, 'schema url is the absolute path even though the schema lives in a different project folder than the doc');
    } finally {
      fs.unlinkSync(schema);
      fs.rmdirSync(tmpA);
      fs.rmdirSync(tmpB);
    }
  });

  test('[F04-FR-13] multi-root workspace: WorkspaceFolder scope stores an absolute path for a schema in a different project folder — a ./ path would resolve inside the doc\'s own project', async () => {
    // The reported bug: bind a schema living in project B to a data file in
    // project A at "Local project" scope. The old code stored
    // "./<path relative to project B>", which every consumer then resolved
    // against project A — pointing at a file in the wrong project.
    const tmpA = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-projA-'));
    const tmpB = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-projB-'));
    const schema = path.join(tmpB, 'schema.json');
    fs.writeFileSync(schema, JSON.stringify({ $schema: 'http://json-schema.org/draft-07/schema#' }));
    try {
      vscode.window.activeTextEditor = { document: makeDoc('json', path.join(tmpA, 'data.json')) };
      vscode.workspace.workspaceFolders = [
        { uri: { fsPath: tmpA }, name: 'projA' },
        { uri: { fsPath: tmpB }, name: 'projB' },
      ] as any;
      vscode.workspace.getWorkspaceFolder.callsFake((u: any) => {
        const p = typeof u === 'string' ? u : u.fsPath;
        if (p.startsWith(tmpA)) {return { uri: { fsPath: tmpA }, name: 'projA' };}
        if (p.startsWith(tmpB)) {return { uri: { fsPath: tmpB }, name: 'projB' };}
        return undefined;
      });
      vscode.workspace.asRelativePath.callsFake((u: any) => {
        const p = typeof u === 'string' ? u : u.fsPath;
        if (p.startsWith(tmpA)) {return path.relative(tmpA, p);}
        if (p.startsWith(tmpB)) {return path.relative(tmpB, p);}
        return p;
      });
      vscode.workspace.findFiles.resolves([{ fsPath: schema }]);
      vscode.window.showQuickPick
        .onFirstCall().callsFake(async (items: any[]) => items.find((i: any) => i.uri))
        .onSecondCall().callsFake(async (items: any[]) => items.find((i: any) => i.target === vscode.ConfigurationTarget.WorkspaceFolder));
      const mgr = new SchemaBindingManager(makeContext());
      await mgr.bindToCurrentFile();
      const stored = getStoredConfig('json', 'schemas') as any[];
      const entry = stored.find((s: any) => s.fileMatch?.includes('data.json'));
      assert.ok(entry, 'binding entry exists for the data file');
      assert.strictEqual(entry.url, schema,
        "url is the schema's absolute path, not './schema.json' which would resolve inside projA");
    } finally {
      fs.unlinkSync(schema);
      fs.rmdirSync(tmpA);
      fs.rmdirSync(tmpB);
    }
  });
});

// ─── Inline binding — integration via bindToCurrentFile [F10] ─────────────────

suite('SchemaBindingManager — inline binding (F10)', () => {
  setup(() => vscode.resetAll());

  test('[F10-FR-01][F10-FR-04][F10-NFR-01] Inline scope inserts $schema as the first key for JSON', async () => {
    const text = '{\n  "a": 1\n}';
    vscode.window.activeTextEditor = { document: makeDoc('json', '/ws/data.json', text) };
    vscode.workspace.getWorkspaceFolder.returns(undefined);
    vscode.workspace.findFiles.resolves([]);
    vscode.window.showQuickPick
      .onFirstCall().callsFake(async (items: any[]) => items.find((i: any) => i.isUrl))
      .onSecondCall().callsFake(async (items: any[]) => items.find((i: any) => i.target === INLINE_SCOPE));
    vscode.window.showInputBox.resolves('https://example.com/schema.json');
    const mgr = new SchemaBindingManager(makeContext());
    await mgr.bindToCurrentFile();
    assert.ok(vscode.workspace.applyEdit.calledOnce);
    const result = applyMockEdit(text, vscode.workspace.applyEdit.firstCall.args[0]);
    assert.deepStrictEqual(JSON.parse(result), { $schema: 'https://example.com/schema.json', a: 1 });
    assert.ok(result.trimStart().startsWith('{\n  "$schema"'));
  });

  test('[F10-FR-02] Inline option is not offered for JSONL files', async () => {
    vscode.window.activeTextEditor = { document: makeDoc('jsonl', '/ws/data.jsonl', '{"a":1}\n') };
    vscode.workspace.getWorkspaceFolder.returns(undefined);
    vscode.workspace.findFiles.resolves([]);
    let scopeItems: any[] = [];
    vscode.window.showQuickPick
      .onFirstCall().callsFake(async (items: any[]) => items.find((i: any) => i.isUrl))
      .onSecondCall().callsFake(async (items: any[]) => { scopeItems = items; return undefined; });
    vscode.window.showInputBox.resolves('https://example.com/schema.json');
    const mgr = new SchemaBindingManager(makeContext());
    await mgr.bindToCurrentFile();
    assert.ok(!scopeItems.some((i: any) => i.target === INLINE_SCOPE));
  });

  test('[F10-FR-03] Remove picker omits Inline when the file has no inline $schema', async () => {
    vscode.window.activeTextEditor = { document: makeDoc('json', '/ws/data.json', '{"a":1}') };
    vscode.workspace.getWorkspaceFolder.returns(undefined);
    vscode.workspace.findFiles.resolves([]);
    let scopeItems: any[] = [];
    vscode.window.showQuickPick
      .onFirstCall().callsFake(async (items: any[]) => items.find((i: any) => i.isRemove))
      .onSecondCall().callsFake(async (items: any[]) => { scopeItems = items; return undefined; });
    const mgr = new SchemaBindingManager(makeContext());
    await mgr.bindToCurrentFile();
    assert.ok(!scopeItems.some((i: any) => i.target === INLINE_SCOPE));
  });

  test('[F10-FR-03][F10-FR-10][F10-FR-11] Remove picker offers Inline and removes $schema when present', async () => {
    const text = '{\n  "$schema": "./s.json",\n  "a": 1\n}';
    vscode.window.activeTextEditor = { document: makeDoc('json', '/ws/data.json', text) };
    vscode.workspace.getWorkspaceFolder.returns(undefined);
    vscode.workspace.findFiles.resolves([]);
    vscode.window.showQuickPick
      .onFirstCall().callsFake(async (items: any[]) => items.find((i: any) => i.isRemove))
      .onSecondCall().callsFake(async (items: any[]) => items.find((i: any) => i.target === INLINE_SCOPE));
    const mgr = new SchemaBindingManager(makeContext());
    await mgr.bindToCurrentFile();
    assert.ok(vscode.workspace.applyEdit.calledOnce);
    const result = applyMockEdit(text, vscode.workspace.applyEdit.firstCall.args[0]);
    assert.deepStrictEqual(JSON.parse(result), { a: 1 });
  });

  test('[F10-FR-06] Inline binding on a JSON array root shows an error and does not modify anything', async () => {
    const text = '[1,2,3]';
    vscode.window.activeTextEditor = { document: makeDoc('json', '/ws/data.json', text) };
    vscode.workspace.getWorkspaceFolder.returns(undefined);
    vscode.workspace.findFiles.resolves([]);
    vscode.window.showQuickPick
      .onFirstCall().callsFake(async (items: any[]) => items.find((i: any) => i.isUrl))
      .onSecondCall().callsFake(async (items: any[]) => items.find((i: any) => i.target === INLINE_SCOPE));
    vscode.window.showInputBox.resolves('https://example.com/schema.json');
    const mgr = new SchemaBindingManager(makeContext());
    await mgr.bindToCurrentFile();
    assert.ok(!vscode.workspace.applyEdit.called);
    assert.ok(vscode.window.showErrorMessage.calledOnce);
  });

  test('[F10-FR-09] Inline YAML binding writes a directive when redhat.vscode-yaml is installed', async () => {
    const text = 'foo: 1\n';
    vscode.window.activeTextEditor = { document: makeDoc('yaml', '/ws/data.yaml', text) };
    vscode.workspace.getWorkspaceFolder.returns(undefined);
    vscode.workspace.findFiles.resolves([]);
    vscode.extensions.getExtension.returns({ id: 'redhat.vscode-yaml' });
    vscode.window.showQuickPick
      .onFirstCall().callsFake(async (items: any[]) => items.find((i: any) => i.isUrl))
      .onSecondCall().callsFake(async (items: any[]) => items.find((i: any) => i.target === INLINE_SCOPE));
    vscode.window.showInputBox.resolves('https://example.com/schema.json');
    const mgr = new SchemaBindingManager(makeContext());
    await mgr.bindToCurrentFile();
    const result = applyMockEdit(text, vscode.workspace.applyEdit.firstCall.args[0]);
    assert.strictEqual(result, '# yaml-language-server: $schema=https://example.com/schema.json\nfoo: 1\n');
  });

  test('[F10-FR-09] Inline YAML binding writes a plain key when redhat.vscode-yaml is absent', async () => {
    const text = 'foo: 1\n';
    vscode.window.activeTextEditor = { document: makeDoc('yaml', '/ws/data.yaml', text) };
    vscode.workspace.getWorkspaceFolder.returns(undefined);
    vscode.workspace.findFiles.resolves([]);
    vscode.window.showQuickPick
      .onFirstCall().callsFake(async (items: any[]) => items.find((i: any) => i.isUrl))
      .onSecondCall().callsFake(async (items: any[]) => items.find((i: any) => i.target === INLINE_SCOPE));
    vscode.window.showInputBox.resolves('https://example.com/schema.json');
    const mgr = new SchemaBindingManager(makeContext());
    await mgr.bindToCurrentFile();
    const result = applyMockEdit(text, vscode.workspace.applyEdit.firstCall.args[0]);
    assert.strictEqual(result, '$schema: https://example.com/schema.json\nfoo: 1\n');
  });

  test('[Workspace trust] Inline binding is blocked in untrusted workspaces', async () => {
    (vscode.workspace as any).isTrusted = false;
    vscode.window.activeTextEditor = { document: makeDoc('json', '/ws/data.json', '{"a":1}') };
    vscode.workspace.getWorkspaceFolder.returns(undefined);
    vscode.workspace.findFiles.resolves([]);
    vscode.window.showQuickPick
      .onFirstCall().callsFake(async (items: any[]) => items.find((i: any) => i.isUrl))
      .onSecondCall().callsFake(async (items: any[]) => items.find((i: any) => i.target === INLINE_SCOPE));
    vscode.window.showInputBox.resolves('https://example.com/schema.json');
    const mgr = new SchemaBindingManager(makeContext());
    await mgr.bindToCurrentFile();
    assert.ok(!vscode.workspace.applyEdit.called);
    assert.ok(vscode.window.showWarningMessage.called);
  });

  test('[F10-FR-05] Inline binding uses a relative path for a schema inside the same workspace folder', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-'));
    const schema = path.join(tmp, 'schema.json');
    fs.writeFileSync(schema, JSON.stringify({ $schema: 'http://json-schema.org/draft-07/schema#' }));
    try {
      const text = '{"a":1}';
      vscode.window.activeTextEditor = { document: makeDoc('json', path.join(tmp, 'data.json'), text) };
      vscode.workspace.getWorkspaceFolder.returns({ uri: { fsPath: tmp } });
      vscode.workspace.findFiles.resolves([{ fsPath: schema }]);
      vscode.workspace.asRelativePath.callsFake((u: any) => path.basename(typeof u === 'string' ? u : u.fsPath));
      vscode.window.showQuickPick
        .onFirstCall().callsFake(async (items: any[]) => items.find((i: any) => i.uri))
        .onSecondCall().callsFake(async (items: any[]) => items.find((i: any) => i.target === INLINE_SCOPE));
      const mgr = new SchemaBindingManager(makeContext());
      await mgr.bindToCurrentFile();
      const result = applyMockEdit(text, vscode.workspace.applyEdit.firstCall.args[0]);
      assert.deepStrictEqual(JSON.parse(result), { $schema: './schema.json', a: 1 });
      assert.ok(!vscode.window.showInformationMessage.called);
    } finally {
      fs.unlinkSync(schema);
      fs.rmdirSync(tmp);
    }
  });

  test('[F10-FR-05] Inline binding uses an absolute path and warns when the schema is outside the workspace', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-'));
    const schema = path.join(tmp, 'schema.json');
    fs.writeFileSync(schema, JSON.stringify({ $schema: 'http://json-schema.org/draft-07/schema#' }));
    try {
      const text = '{"a":1}';
      vscode.window.activeTextEditor = { document: makeDoc('json', '/ws/data.json', text) };
      // Neither the doc nor the picked schema resolve to a workspace folder.
      vscode.workspace.getWorkspaceFolder.returns(undefined);
      vscode.workspace.findFiles.resolves([{ fsPath: schema }]);
      vscode.window.showQuickPick
        .onFirstCall().callsFake(async (items: any[]) => items.find((i: any) => i.uri))
        .onSecondCall().callsFake(async (items: any[]) => items.find((i: any) => i.target === INLINE_SCOPE));
      const mgr = new SchemaBindingManager(makeContext());
      await mgr.bindToCurrentFile();
      const result = applyMockEdit(text, vscode.workspace.applyEdit.firstCall.args[0]);
      assert.deepStrictEqual(JSON.parse(result), { $schema: schema, a: 1 });
      assert.ok(vscode.window.showInformationMessage.calledOnce);
    } finally {
      fs.unlinkSync(schema);
      fs.rmdirSync(tmp);
    }
  });

  test('[F10-FR-05] Inline binding uses an absolute path and warns when the schema is in a different workspace folder (multi-root)', async () => {
    const tmpA = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-projA-'));
    const tmpB = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-projB-'));
    const schema = path.join(tmpB, 'schema.json');
    fs.writeFileSync(schema, JSON.stringify({ $schema: 'http://json-schema.org/draft-07/schema#' }));
    try {
      const text = '{"a":1}';
      vscode.window.activeTextEditor = { document: makeDoc('json', path.join(tmpA, 'data.json'), text) };
      vscode.workspace.workspaceFolders = [
        { uri: { fsPath: tmpA }, name: 'projA' },
        { uri: { fsPath: tmpB }, name: 'projB' },
      ] as any;
      vscode.workspace.getWorkspaceFolder.callsFake((u: any) => {
        const p = typeof u === 'string' ? u : u.fsPath;
        if (p.startsWith(tmpA)) {return { uri: { fsPath: tmpA }, name: 'projA' };}
        if (p.startsWith(tmpB)) {return { uri: { fsPath: tmpB }, name: 'projB' };}
        return undefined;
      });
      vscode.workspace.asRelativePath.callsFake((u: any) => {
        const p = typeof u === 'string' ? u : u.fsPath;
        if (p.startsWith(tmpA)) {return path.relative(tmpA, p);}
        if (p.startsWith(tmpB)) {return path.relative(tmpB, p);}
        return p;
      });
      vscode.workspace.findFiles.resolves([{ fsPath: schema }]);
      vscode.window.showQuickPick
        .onFirstCall().callsFake(async (items: any[]) => items.find((i: any) => i.uri))
        .onSecondCall().callsFake(async (items: any[]) => items.find((i: any) => i.target === INLINE_SCOPE));
      const mgr = new SchemaBindingManager(makeContext());
      await mgr.bindToCurrentFile();
      const result = applyMockEdit(text, vscode.workspace.applyEdit.firstCall.args[0]);
      assert.deepStrictEqual(JSON.parse(result), { $schema: schema, a: 1 },
        "embedded value is the schema's absolute path — a './' path would resolve inside projA, the doc's folder");
      assert.ok(vscode.window.showInformationMessage.calledOnce, 'portability warning shown');
    } finally {
      fs.unlinkSync(schema);
      fs.rmdirSync(tmpA);
      fs.rmdirSync(tmpB);
    }
  });
});

// ─── Catalog binding [F12] ────────────────────────────────────────────────────

suite('SchemaBindingManager — catalog binding (F12)', () => {
  setup(() => vscode.resetAll());

  test('[F12-FR-01] a "Browse catalog…" item is offered only when a catalog is wired in', async () => {
    let items: any[] = [];
    vscode.window.activeTextEditor = { document: makeDoc('json', '/ws/data.json', '{"a":1}') };
    vscode.workspace.getWorkspaceFolder.returns(undefined);
    vscode.workspace.findFiles.resolves([]);
    vscode.window.showQuickPick.callsFake(async (i: any[]) => { items = i; return undefined; });
    const catalog = { browse: async () => undefined };
    const mgr = new SchemaBindingManager(makeContext(), catalog);
    await mgr.bindToCurrentFile();
    assert.ok(items.some((i: any) => i.isCatalog));
  });

  test('no catalog item when no catalog is wired in', async () => {
    let items: any[] = [];
    vscode.window.activeTextEditor = { document: makeDoc('json', '/ws/data.json', '{"a":1}') };
    vscode.workspace.getWorkspaceFolder.returns(undefined);
    vscode.workspace.findFiles.resolves([]);
    vscode.window.showQuickPick.callsFake(async (i: any[]) => { items = i; return undefined; });
    const mgr = new SchemaBindingManager(makeContext());
    await mgr.bindToCurrentFile();
    assert.ok(!items.some((i: any) => i.isCatalog));
  });

  test('[F12-FR-02] selecting a catalog schema binds its URL via the normal scope flow', async () => {
    const text = '{\n  "a": 1\n}';
    vscode.window.activeTextEditor = { document: makeDoc('json', '/ws/data.json', text) };
    vscode.workspace.getWorkspaceFolder.returns(undefined);
    vscode.workspace.findFiles.resolves([]);
    vscode.window.showQuickPick
      .onFirstCall().callsFake(async (i: any[]) => i.find((x: any) => x.isCatalog))
      .onSecondCall().callsFake(async (i: any[]) => i.find((x: any) => x.target === INLINE_SCOPE));
    const catalog = { browse: async () => 'https://schemastore.org/package.json' };
    const mgr = new SchemaBindingManager(makeContext(), catalog);
    await mgr.bindToCurrentFile();
    assert.ok(vscode.workspace.applyEdit.calledOnce);
    const result = applyMockEdit(text, vscode.workspace.applyEdit.firstCall.args[0]);
    assert.deepStrictEqual(JSON.parse(result), { $schema: 'https://schemastore.org/package.json', a: 1 });
  });

  test('cancelling the catalog picker aborts without binding', async () => {
    vscode.window.activeTextEditor = { document: makeDoc('json', '/ws/data.json', '{"a":1}') };
    vscode.workspace.getWorkspaceFolder.returns(undefined);
    vscode.workspace.findFiles.resolves([]);
    vscode.window.showQuickPick.onFirstCall().callsFake(async (i: any[]) => i.find((x: any) => x.isCatalog));
    const catalog = { browse: async () => undefined };
    const mgr = new SchemaBindingManager(makeContext(), catalog);
    await mgr.bindToCurrentFile();
    assert.ok(!vscode.workspace.applyEdit.called);
  });
});

// ─── TOML inline-only binding [F11] ──────────────────────────────────────────

suite('SchemaBindingManager — TOML inline binding (F11)', () => {
  setup(() => vscode.resetAll());

  test('[F11-FR-12][F11-FR-13] the TOML scope picker offers Inline only, with the explanatory subtitle', async () => {
    let scopeItems: any[] = [];
    let scopeOptions: any;
    vscode.window.activeTextEditor = { document: makeDoc('toml', '/ws/config.toml', 'title = "x"\n') };
    vscode.workspace.getWorkspaceFolder.returns(undefined);
    vscode.workspace.findFiles.resolves([]);
    vscode.window.showQuickPick
      .onFirstCall().callsFake(async (items: any[]) => items.find((i: any) => i.isUrl))
      .onSecondCall().callsFake(async (items: any[], options: any) => { scopeItems = items; scopeOptions = options; return undefined; });
    vscode.window.showInputBox.resolves('https://example.com/schema.json');
    const mgr = new SchemaBindingManager(makeContext());
    await mgr.bindToCurrentFile();
    assert.strictEqual(scopeItems.length, 1);
    assert.strictEqual(scopeItems[0].target, INLINE_SCOPE);
    assert.match(scopeOptions.placeHolder, /TOML binding is inline only/);
  });

  test('[F11-FR-16] binding a TOML file writes "$schema" = "<ref>" as the first line', async () => {
    const text = 'title = "x"\nn = 1\n';
    vscode.window.activeTextEditor = { document: makeDoc('toml', '/ws/config.toml', text) };
    vscode.workspace.getWorkspaceFolder.returns(undefined);
    vscode.workspace.findFiles.resolves([]);
    vscode.window.showQuickPick
      .onFirstCall().callsFake(async (items: any[]) => items.find((i: any) => i.isUrl))
      .onSecondCall().callsFake(async (items: any[]) => items[0]);
    vscode.window.showInputBox.resolves('https://example.com/s.json');
    const mgr = new SchemaBindingManager(makeContext());
    await mgr.bindToCurrentFile();
    assert.ok(vscode.workspace.applyEdit.calledOnce);
    const result = applyMockEdit(text, vscode.workspace.applyEdit.firstCall.args[0]);
    assert.ok(result.startsWith('"$schema" = "https://example.com/s.json"\n'), result);
  });

  test('[F11-FR-17] removing a TOML binding strips the "$schema" line, leaving valid TOML', async () => {
    const { parseToml } = require('../../core/languages');
    const text = '"$schema" = "./s.json"\ntitle = "x"\n';
    vscode.window.activeTextEditor = { document: makeDoc('toml', '/ws/config.toml', text) };
    vscode.workspace.getWorkspaceFolder.returns(undefined);
    vscode.workspace.findFiles.resolves([]);
    vscode.window.showQuickPick
      .onFirstCall().callsFake(async (items: any[]) => items.find((i: any) => i.isRemove))
      .onSecondCall().callsFake(async (items: any[]) => items[0]);
    const mgr = new SchemaBindingManager(makeContext());
    await mgr.bindToCurrentFile();
    assert.ok(vscode.workspace.applyEdit.calledOnce);
    const result = applyMockEdit(text, vscode.workspace.applyEdit.firstCall.args[0]);
    assert.strictEqual(result, 'title = "x"\n');
    assert.deepStrictEqual(parseToml(result), { title: 'x' });
  });

  test('[F11-FR-11] the status bar shows the inline schema for a TOML file', () => {
    vscode.workspace.asRelativePath.callsFake(() => 'config.toml');
    new SchemaBindingManager(makeContext());
    const cb = vscode.window.onDidChangeActiveTextEditor.lastCall.args[0];
    cb({ document: makeDoc('toml', '/ws/config.toml', '"$schema" = "./s.json"\ntitle = "x"\n') });
    assert.ok(statusBarItem.text.includes('file-symlink-file'));
    assert.ok(statusBarItem.text.includes('s'));
  });
});

// ─── refresh() inline precedence [F10-FR-12][F10-FR-13][F10-FR-15] ────────────

suite('SchemaBindingManager — refresh() inline precedence', () => {
  setup(() => vscode.resetAll());

  function trigger(doc: any) {
    new SchemaBindingManager(makeContext());
    const cb = vscode.window.onDidChangeActiveTextEditor.lastCall.args[0];
    cb({ document: doc });
  }

  test('inline $schema takes precedence over a settings binding and shows the inline icon', () => {
    setConfig('json', 'schemas', [{ url: './other.json', fileMatch: ['data.json'] }]);
    vscode.workspace.asRelativePath.callsFake(() => 'data.json');
    trigger(makeDoc('json', '/ws/data.json', '{"$schema":"./inline.json","a":1}'));
    assert.ok(statusBarItem.text.includes('file-symlink-file'));
    assert.ok(statusBarItem.text.includes('inline'));
    assert.ok(statusBarItem.tooltip?.includes('other.json'));
  });

  test('shows the inline icon when there is no settings binding at all', () => {
    setConfig('json', 'schemas', []);
    vscode.workspace.asRelativePath.callsFake(() => 'data.json');
    trigger(makeDoc('json', '/ws/data.json', '{"$schema":"./inline.json"}'));
    assert.ok(statusBarItem.text.includes('inline'));
    assert.ok(!statusBarItem.tooltip?.includes('Note:'));
  });
});

// ─── Native schema detection in the status bar (F04-FR-15) ───────────────────

suite('[F04-FR-15] SchemaBindingManager — native schema detection', () => {
  setup(() => vscode.resetAll());

  /** Construct the manager with `doc` active so the constructor's refresh runs. */
  function withActive(doc: any, catalog?: any) {
    vscode.window.activeTextEditor = { document: doc };
    return new SchemaBindingManager(makeContext(), catalog);
  }

  const commitlintCatalog = {
    browse: async () => undefined,
    getCachedEntries: () => [{
      name: 'commitlint',
      url: 'https://json.schemastore.org/commitlintrc.json',
      fileMatch: ['**/.commitlintrc.json'],
    }],
    warm: async () => { /* already cached */ },
  };

  test('shows an "auto" state for a SchemaStore-catalog match instead of unbound', () => {
    vscode.workspace.asRelativePath.callsFake(() => '.commitlintrc.json');
    withActive(makeDoc('json', '/ws/.commitlintrc.json'), commitlintCatalog);
    assert.match(statusBarItem.text, /commitlint \(auto\)/);
    assert.ok(!statusBarItem.text.includes('unbound'));
    assert.match(String(statusBarItem.tooltip), /matched automatically by file name \(schema catalog\)/i);
    // [F04-FR-15] a catalog match is not claimed to be VS Code's own resolution
    assert.ok(!/by VS Code/.test(String(statusBarItem.tooltip)));
  });

  test('shows an "auto" state for an extension jsonValidation match', () => {
    vscode.extensions.all = [{ packageJSON: { contributes: { jsonValidation: [
      { fileMatch: 'package.json', url: 'https://x/package.json' },
    ] } } }];
    vscode.workspace.asRelativePath.callsFake(() => 'package.json');
    withActive(makeDoc('json', '/ws/package.json'));
    assert.match(statusBarItem.text, /package \(auto\)/);
    assert.match(String(statusBarItem.tooltip), /provided automatically by an installed extension/i);
  });

  test('[F04-FR-07] still shows "unbound" when nothing matches', () => {
    vscode.workspace.asRelativePath.callsFake(() => 'random-data.json');
    withActive(makeDoc('json', '/ws/random-data.json'), commitlintCatalog);
    assert.match(statusBarItem.text, /Schema: unbound/);
  });

  test('an explicit settings binding takes precedence over an auto match', () => {
    setConfig('json', 'schemas', [{ url: '/ws/s.json', fileMatch: ['data.json'] }]);
    vscode.workspace.asRelativePath.callsFake(() => 'data.json');
    const catalog = {
      browse: async () => undefined,
      getCachedEntries: () => [{ name: 'x', url: 'u', fileMatch: ['data.json'] }],
      warm: async () => {},
    };
    withActive(makeDoc('json', '/ws/data.json'), catalog);
    assert.ok(statusBarItem.text.includes('s'));
    assert.ok(!statusBarItem.text.includes('auto'));
  });

  test('warms the catalog once, then refreshes so a later match can appear', async () => {
    let warmCalls = 0;
    const catalog = {
      browse: async () => undefined,
      getCachedEntries: () => [],
      warm: async () => { warmCalls++; },
    };
    vscode.workspace.asRelativePath.callsFake(() => '.commitlintrc.json');
    withActive(makeDoc('json', '/ws/.commitlintrc.json'), catalog);
    await new Promise(r => setImmediate(r));
    assert.strictEqual(warmCalls, 1, 'catalog must be warmed exactly once per session');
  });

  test('[F03-FR-16] detectNativeSchema() is public and returns the matched schema URL', () => {
    vscode.workspace.asRelativePath.callsFake(() => '.commitlintrc.json');
    const mgr = withActive(makeDoc('json', '/ws/.commitlintrc.json'), commitlintCatalog);
    const match = mgr.detectNativeSchema(makeDoc('json', '/ws/.commitlintrc.json'));
    assert.ok(match, 'a native match should be returned');
    assert.strictEqual(match!.url, 'https://json.schemastore.org/commitlintrc.json');
  });
});

// ─── Generate Schema wand is never gated by binding state (F06-FR-02) ────────

suite('[F06-FR-02] SchemaBindingManager — no hasSchemaBinding context key', () => {
  setup(() => vscode.resetAll());

  function withActive(doc: any, catalog?: any) {
    vscode.window.activeTextEditor = { document: doc };
    return new SchemaBindingManager(makeContext(), catalog);
  }

  const hasBindingCalls = () => vscode.commands.executeCommand.getCalls()
    .filter((c: any) => c.args[0] === 'setContext' && c.args[1] === 'jsonschema.hasSchemaBinding');

  test('a settings binding does not publish a hasSchemaBinding context key', () => {
    setConfig('json', 'schemas', [{ url: './myschema.json', fileMatch: ['data.json'] }]);
    vscode.workspace.asRelativePath.callsFake(() => 'data.json');
    withActive(makeDoc('json', '/ws/data.json'));
    assert.strictEqual(hasBindingCalls().length, 0);
  });

  test('a natively-resolved (auto) schema does not publish a hasSchemaBinding context key', () => {
    vscode.workspace.asRelativePath.callsFake(() => '.commitlintrc.json');
    withActive(makeDoc('json', '/ws/.commitlintrc.json'), {
      browse: async () => undefined,
      getCachedEntries: () => [{
        name: 'commitlint',
        url: 'https://json.schemastore.org/commitlintrc.json',
        fileMatch: ['**/.commitlintrc.json'],
      }],
      warm: async () => {},
    });
    assert.strictEqual(hasBindingCalls().length, 0);
  });

  test('no binding at all does not publish a hasSchemaBinding context key', () => {
    vscode.workspace.asRelativePath.callsFake(() => 'random-data.json');
    withActive(makeDoc('json', '/ws/random-data.json'));
    assert.strictEqual(hasBindingCalls().length, 0);
  });
});
