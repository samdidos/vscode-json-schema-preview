import * as assert from 'assert';
import * as vscode from '../mocks/vscode';
import { getStoredConfig, setScopedConfig } from '../mocks/vscode';

const { configurePreview } = require('../../editor/ConfigWebPanel');

suite('[F09-FR-01][F09-FR-12][F09-FR-13][F09-FR-14] configurePreview()', () => {
  setup(() => {
    vscode.resetAll();
    (vscode.workspace as any).workspaceFile = undefined;
  });

  test('with no workspace folders, seeds and opens User settings without prompting', async () => {
    vscode.workspace.workspaceFolders = undefined;

    await configurePreview();

    assert.strictEqual(vscode.window.showQuickPick.called, false, 'single option skips the picker');
    assert.deepStrictEqual(getStoredConfig('jsonschema', 'config'), {});
    assert.ok(
      vscode.commands.executeCommand.calledWith(
        'workbench.action.openSettingsJson',
        { revealSetting: { key: 'jsonschema.config' } }
      ),
      'opened the User settings.json with the key revealed'
    );
  });

  test('offers Workspace Folder and User when a single folder is open (no .code-workspace)', async () => {
    vscode.workspace.workspaceFolders = [{ uri: { fsPath: '/ws' }, name: 'ws' }];
    vscode.workspace.getWorkspaceFolder.returns(undefined);
    vscode.window.showQuickPick.callsFake(async (items: any[]) => {
      assert.strictEqual(items.length, 2, 'Workspace option hidden without a .code-workspace file');
      return items.find((i: any) => i.target === vscode.ConfigurationTarget.WorkspaceFolder);
    });

    await configurePreview();

    assert.deepStrictEqual(getStoredConfig('jsonschema', 'config'), {});
    assert.ok(
      vscode.commands.executeCommand.calledWith(
        'workbench.action.openWorkspaceSettingsFile',
        { revealSetting: { key: 'jsonschema.config' } }
      )
    );
  });

  test('also offers Workspace when a .code-workspace file is active (multi-root)', async () => {
    vscode.workspace.workspaceFolders = [
      { uri: { fsPath: '/ws/a' }, name: 'a' },
      { uri: { fsPath: '/ws/b' }, name: 'b' },
    ];
    (vscode.workspace as any).workspaceFile = { fsPath: '/ws/proj.code-workspace' };
    vscode.window.showQuickPick.callsFake(async (items: any[]) => {
      assert.strictEqual(items.length, 3, 'Folder, Workspace, and User are all offered');
      return items.find((i: any) => i.target === vscode.ConfigurationTarget.Workspace);
    });

    await configurePreview();

    assert.deepStrictEqual(getStoredConfig('jsonschema', 'config'), {});
  });

  test('does not overwrite an existing own value at the chosen scope', async () => {
    vscode.workspace.workspaceFolders = [{ uri: { fsPath: '/ws' }, name: 'ws' }];
    const jsTemplateConfig: Record<string, unknown> = JSON.parse('{"template_name":"js"}');
    setScopedConfig('jsonschema', 'config', {
      workspaceFolder: [['/ws', jsTemplateConfig]],
    });
    vscode.window.showQuickPick.callsFake(async (items: any[]) =>
      items.find((i: any) => i.target === vscode.ConfigurationTarget.WorkspaceFolder)
    );

    await configurePreview();

    assert.strictEqual(getStoredConfig('jsonschema', 'config'), undefined, 'no seed write happened');
  });

  test('does nothing when the picker is dismissed', async () => {
    vscode.workspace.workspaceFolders = [{ uri: { fsPath: '/ws' }, name: 'ws' }];
    (vscode.workspace as any).workspaceFile = { fsPath: '/ws/proj.code-workspace' };
    vscode.window.showQuickPick.resolves(undefined);

    await configurePreview();

    assert.strictEqual(getStoredConfig('jsonschema', 'config'), undefined);
    assert.strictEqual(vscode.commands.executeCommand.called, false);
  });
});

suite('[F09-FR-16] withSchemaField()', () => {
  const { withSchemaField } = require('../../editor/ConfigWebPanel');
  const URL = 'https://raw.githubusercontent.com/coveooss/json-schema-for-humans/main/config_schema.json';

  test('[F09-FR-16] adds $schema first and keeps the rest byte for byte, comments included', () => {
    const text = '{\n    // my template\n    "template_name": "md",   "show_toc": false\n}\n';
    assert.strictEqual(withSchemaField(text),
      `{\n    "$schema": "${URL}",\n    // my template\n    "template_name": "md",   "show_toc": false\n}\n`);
  });

  test('[F09-FR-16] keeps tabs and CRLF', () => {
    const text = '{\r\n\t"template_name": "md"\r\n}';
    assert.strictEqual(withSchemaField(text), `{\r\n\t"$schema": "${URL}",\r\n\t"template_name": "md"\r\n}`);
  });

  test('[F09-FR-16] an empty object gets the member', () => {
    assert.strictEqual(JSON.parse(withSchemaField('{}')).$schema, URL);
  });

  test('[F09-FR-16] leaves files that have $schema, are not objects, or do not parse', () => {
    for (const text of ['{"$schema": "x"}', '[1]', '{"a": ', '']) {
      assert.strictEqual(withSchemaField(text), undefined, text);
    }
  });
});

suite('[F09-FR-15] ensureConfigSchemaBinding()', () => {
  const { ensureConfigSchemaBinding } = require('../../editor/ConfigWebPanel');
  const sinon = require('sinon');
  const folderA = { uri: { fsPath: '/a' }, name: 'a' };
  let update: any;

  setup(() => {
    vscode.resetAll();
    update = sinon.stub().resolves();
  });

  function stubConfig(effective: unknown, own: unknown) {
    vscode.workspace.getConfiguration.callsFake((section: string) => {
      assert.strictEqual(section, 'json');
      return { get: () => effective, inspect: () => ({ workspaceFolderValue: own, globalValue: effective }), update };
    });
  }

  test('[F09-FR-15] outside any workspace folder, writes nothing', async () => {
    vscode.workspace.getWorkspaceFolder.returns(undefined);
    stubConfig([], undefined);
    await ensureConfigSchemaBinding('/elsewhere/.json-schema-preview-config.json');
    assert.strictEqual(update.called, false);
  });

  test('[F09-FR-15] an association at any level already covering the file: nothing written', async () => {
    vscode.workspace.getWorkspaceFolder.returns(folderA);
    stubConfig([{ url: 'u', fileMatch: ['.json-schema-preview-config.json'] }], undefined);
    await ensureConfigSchemaBinding('/a/.json-schema-preview-config.json');
    assert.strictEqual(update.called, false);
  });

  test('[F09-FR-15] writes to the config file\'s folder, extending only its own value — user associations are not copied', async () => {
    vscode.workspace.getWorkspaceFolder.returns(folderA);
    const own = [{ url: 'mine', fileMatch: ['x.json'] }];
    stubConfig([...own, { url: 'from-user', fileMatch: ['y.json'] }], own);
    await ensureConfigSchemaBinding('/a/.json-schema-preview-config.json');
    assert.ok(vscode.workspace.getWorkspaceFolder.firstCall.args[0].fsPath.endsWith('.json-schema-preview-config.json'));
    const [key, value, target] = update.firstCall.args;
    assert.strictEqual(key, 'schemas');
    assert.strictEqual(target, vscode.ConfigurationTarget.WorkspaceFolder);
    assert.deepStrictEqual(value.map((s: any) => s.url), ['mine', 'https://raw.githubusercontent.com/coveooss/json-schema-for-humans/main/config_schema.json']);
  });

  test('[F09-FR-15] malformed settings values are tolerated', async () => {
    vscode.workspace.getWorkspaceFolder.returns(folderA);
    stubConfig('nonsense', { not: 'an array' });
    await ensureConfigSchemaBinding('/a/.json-schema-preview-config.json');
    assert.strictEqual(update.firstCall.args[1].length, 1);
  });
});

suite('[F09-FR-03][F09-FR-04][F09-FR-05] openConfigFile()', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const { openConfigFile } = require('../../editor/ConfigWebPanel');
  let dir: string;

  setup(() => {
    vscode.resetAll();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfgpanel-'));
    vscode.workspace.workspaceFolders = [{ uri: { fsPath: dir }, name: 'ws' }];
    vscode.workspace.openTextDocument.resolves({ uri: 'doc' });
  });
  teardown(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('[F09-FR-05] creates the file at the workspace root with only $schema, then opens it', async () => {
    await openConfigFile();
    const file = path.join(dir, '.json-schema-preview-config.json');
    assert.deepStrictEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf-8'))), ['$schema']);
    assert.strictEqual(vscode.workspace.openTextDocument.firstCall.args[0].fsPath, file);
    assert.ok(vscode.window.showTextDocument.calledWith({ uri: 'doc' }, { preview: false }));
  });

  test('[F09-FR-03][F09-FR-16] an existing file keeps its values; only $schema is added', async () => {
    const file = path.join(dir, '.json-schema-preview-config.json');
    fs.writeFileSync(file, '{\n  // keep me\n  "template_name": "md"\n}\n');
    await openConfigFile();
    const text = fs.readFileSync(file, 'utf-8');
    assert.ok(text.includes('// keep me\n  "template_name": "md"\n}'));
    assert.ok(text.startsWith('{\n  "$schema": '));
  });

  test('[F09-FR-04] with no workspace folder, says so and opens nothing', async () => {
    vscode.workspace.workspaceFolders = undefined;
    await openConfigFile();
    assert.ok(vscode.window.showErrorMessage.calledOnce);
    assert.strictEqual(vscode.workspace.openTextDocument.called, false);
  });
});
