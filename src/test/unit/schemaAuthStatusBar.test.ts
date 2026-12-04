import * as assert from 'assert';
import * as vscode from '../mocks/vscode';
import { statusBarItem, setConfig } from '../mocks/vscode';

const { SchemaAuthStatusBar } = require('../../editor/SchemaAuthStatusBar');

function makeContext() {
  return { subscriptions: [] as any[] };
}

function makeDoc(schemaUrl?: string, languageId = 'json') {
  const text = schemaUrl
    ? JSON.stringify({ $schema: schemaUrl, type: 'object' })
    : JSON.stringify({ type: 'object' });
  return { languageId, getText: () => text, uri: { fsPath: '/ws/data.json' } };
}

/** Flush the single microtask `update()` awaits before mutating status-bar state. */
async function tick() {
  await Promise.resolve();
  await Promise.resolve();
}

setup(() => vscode.resetAll());

suite('[F07-FR-10] SchemaAuthStatusBar construction', () => {
  test('creates a right-aligned status bar item at priority 1 and tracks it', () => {
    const ctx = makeContext();
    SchemaAuthStatusBar.register({ isConfigured: async () => false }, ctx);
    assert.ok(
      vscode.window.createStatusBarItem.calledWith(
        'jsonschema.auth', vscode.StatusBarAlignment.Right, 1,
      ),
    );
    assert.ok(ctx.subscriptions.includes(statusBarItem));
  });

  test('[F07-FR-16] names the entry so it is identifiable in the status bar hide menu', () => {
    SchemaAuthStatusBar.register({ isConfigured: async () => false }, makeContext());
    assert.strictEqual(statusBarItem.name, 'JSON Schema Authentication');
  });

  test('[F07-FR-16] creates the entry with an explicit, stable id', () => {
    SchemaAuthStatusBar.register({ isConfigured: async () => false }, makeContext());
    assert.strictEqual(
      vscode.window.createStatusBarItem.firstCall.args[0], 'jsonschema.auth',
    );
  });

  test('registers onDidChangeActiveTextEditor and onDidChangeSessions listeners', () => {
    SchemaAuthStatusBar.register({ isConfigured: async () => false }, makeContext());
    assert.ok(vscode.window.onDidChangeActiveTextEditor.called);
    assert.ok(vscode.authentication.onDidChangeSessions.called);
  });

  test('hides on construction when there is no active editor', async () => {
    vscode.window.activeTextEditor = undefined;
    SchemaAuthStatusBar.register({ isConfigured: async () => false }, makeContext());
    await tick();
    assert.ok(statusBarItem.hide.called);
  });
});

suite('[F07-FR-10] SchemaAuthStatusBar — schema resolution', () => {
  test('hides when the active document has no schema at all', async () => {
    vscode.window.activeTextEditor = { document: makeDoc(undefined) };
    SchemaAuthStatusBar.register({ isConfigured: async () => false }, makeContext());
    await tick();
    assert.ok(statusBarItem.hide.called);
  });

  test('hides, without an unhandled rejection, when the credential lookup fails', async () => {
    vscode.window.activeTextEditor = { document: makeDoc('https://example.com/s.json') };
    SchemaAuthStatusBar.register({ isConfigured: async () => { throw new Error('keychain locked'); } }, makeContext());
    await tick();
    await tick();
    assert.ok(statusBarItem.hide.called);
    assert.ok(!statusBarItem.show.called);
  });

  test('hides when the schema is a local path (not remote)', async () => {
    vscode.window.activeTextEditor = { document: makeDoc('./local.schema.json') };
    SchemaAuthStatusBar.register({ isConfigured: async () => false }, makeContext());
    await tick();
    assert.ok(statusBarItem.hide.called);
  });

  test('shows $(unlock) with a warning background when the remote schema is not configured', async () => {
    vscode.window.activeTextEditor = { document: makeDoc('https://example.com/s.json') };
    SchemaAuthStatusBar.register({ isConfigured: async () => false }, makeContext());
    await tick();
    assert.strictEqual(statusBarItem.text, '$(unlock)');
    assert.strictEqual(statusBarItem.tooltip, 'Schema at example.com may require authentication\nClick to configure');
    assert.ok(statusBarItem.backgroundColor instanceof vscode.ThemeColor);
    assert.strictEqual((statusBarItem.backgroundColor as any).id, 'statusBarItem.warningBackground');
    const command = statusBarItem.command as { command: string; arguments?: unknown[] };
    assert.strictEqual(command.command, 'jsonschema.configureSchemaAuth');
    assert.deepStrictEqual(command.arguments, ['https://example.com/s.json']);
    assert.ok(statusBarItem.show.called);
  });

  test('an external binding takes precedence over an inline $schema', async () => {
    vscode.workspace.asRelativePath.callsFake(() => 'data.json');
    setConfig('json', 'schemas', [{ url: 'https://bound.example.com/s.json', fileMatch: ['data.json'] }]);
    vscode.window.activeTextEditor = { document: makeDoc('https://inline.example.com/s.json') };
    SchemaAuthStatusBar.register({ isConfigured: async () => false }, makeContext());
    await tick();
    assert.strictEqual(statusBarItem.text, '$(unlock)');
    assert.strictEqual(statusBarItem.tooltip, 'Schema at bound.example.com may require authentication\nClick to configure');
  });

  test('shows $(lock) with no background override when the remote schema is configured', async () => {
    vscode.window.activeTextEditor = { document: makeDoc('https://example.com/s.json') };
    SchemaAuthStatusBar.register({ isConfigured: async () => true }, makeContext());
    await tick();
    assert.strictEqual(statusBarItem.text, '$(lock)');
    assert.strictEqual(statusBarItem.tooltip, 'Schema authenticated\nClick to manage credentials for example.com');
    assert.strictEqual(statusBarItem.backgroundColor, undefined);
    assert.ok(statusBarItem.show.called);
  });
});

suite('[F07-FR-10] SchemaAuthStatusBar — refresh on events', () => {
  test('re-evaluates when the active editor changes', async () => {
    vscode.window.activeTextEditor = undefined;
    SchemaAuthStatusBar.register({ isConfigured: async () => false }, makeContext());
    await tick();
    assert.ok(statusBarItem.hide.called);

    const cb = vscode.window.onDidChangeActiveTextEditor.firstCall.args[0];
    cb({ document: makeDoc('https://example.com/s.json') });
    await tick();
    assert.strictEqual(statusBarItem.text, '$(unlock)');
  });

  test('re-evaluates the current document when the GitHub session changes', async () => {
    let configured = false;
    vscode.window.activeTextEditor = { document: makeDoc('https://example.com/s.json') };
    SchemaAuthStatusBar.register({ isConfigured: async () => configured }, makeContext());
    await tick();
    assert.strictEqual(statusBarItem.text, '$(unlock)');

    configured = true; // simulate the user having just signed in
    const sessionCb = vscode.authentication.onDidChangeSessions.firstCall.args[0];
    sessionCb();
    await tick();
    assert.strictEqual(statusBarItem.text, '$(lock)');
  });
});
