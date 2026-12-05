import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from '../mocks/vscode';
import { setConfig } from '../mocks/vscode';

const { validateCurrentFile, validationDiagnostics } = require('../../editor/ValidationManager');
const { HttpError } = require('../../core/reliability');

function positionAt(text: string, offset: number) {
  const before = text.slice(0, offset);
  const lines = before.split('\n');
  return new vscode.Position(lines.length - 1, lines[lines.length - 1].length);
}

function makeDoc(languageId: string, text: string, fsPath = '/ws/data.json') {
  return {
    languageId,
    getText: () => text,
    uri: { fsPath },
    positionAt: (offset: number) => positionAt(text, offset),
  };
}

function fakeAuth(impl: (url: string) => Promise<string>) {
  return { fetchText: async (url: string) => impl(url) };
}

let tmpDir: string;

setup(() => {
  vscode.resetAll();
  validationDiagnostics.set.resetHistory();
  validationDiagnostics.delete.resetHistory();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jspreview-validate-test-'));
});

teardown(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function activate(doc: any) {
  vscode.window.activeTextEditor = { document: doc };
}

// ── Entry gating ───────────────────────────────────────────────────────────────

suite('[F03-FR-01] validateCurrentFile() — entry gating', () => {
  test('shows an info message when there is no active editor', async () => {
    vscode.window.activeTextEditor = undefined;
    await validateCurrentFile(fakeAuth(async () => '{}') as any)();
    assert.ok(vscode.window.showInformationMessage.calledWith('Open a JSON, JSONL, YAML or TOML file to validate.'));
  });

  test('[F03-FR-02][F11-FR-07] shows an info message for an unsupported language', async () => {
    activate(makeDoc('typescript', 'const x = 1;'));
    await validateCurrentFile(fakeAuth(async () => '{}') as any)();
    assert.ok(vscode.window.showInformationMessage.calledWith(
      'Validation supports JSON, JSONC, JSONL, YAML, and TOML files.',
    ));
  });

  test('[F03-FR-03] warns and offers Bind Schema when nothing is bound', async () => {
    activate(makeDoc('json', '{"name":"Alice"}'));
    vscode.window.showWarningMessage.resolves(undefined);
    await validateCurrentFile(fakeAuth(async () => '{}') as any)();
    assert.ok(vscode.window.showWarningMessage.calledWithMatch(/No schema bound to data\.json/));
    assert.ok(!vscode.commands.executeCommand.called);
  });

  test('clicking "Bind Schema" runs the bind command', async () => {
    activate(makeDoc('json', '{"name":"Alice"}'));
    vscode.window.showWarningMessage.resolves('Bind Schema');
    await validateCurrentFile(fakeAuth(async () => '{}') as any)();
    assert.ok(vscode.commands.executeCommand.calledWith('jsonschema.bindToCurrentFile'));
  });
});

// ── Schema loading failures ───────────────────────────────────────────────────

suite('[F03-FR-04] validateCurrentFile() — schema load failures', () => {
  test('[F07-FR-12] an AuthRequiredError offers Configure Auth', async () => {
    const doc = makeDoc('json', '{"$schema":"https://example.com/s.json","name":"Alice"}');
    activate(doc);
    const { AuthRequiredError } = require('../../editor/SchemaAuthManager');
    vscode.window.showErrorMessage.resolves('Configure Auth');
    await validateCurrentFile(fakeAuth(async () => { throw new AuthRequiredError('https://example.com/s.json', 401); }) as any)();
    assert.ok(vscode.window.showErrorMessage.calledWithMatch(/requires authentication \(HTTP 401\)/));
    assert.ok(vscode.commands.executeCommand.calledWith('jsonschema.configureSchemaAuth', 'https://example.com/s.json'));
  });

  test('dismissing the auth-required prompt runs no command', async () => {
    const doc = makeDoc('json', '{"$schema":"https://example.com/s.json","name":"Alice"}');
    activate(doc);
    const { AuthRequiredError } = require('../../editor/SchemaAuthManager');
    vscode.window.showErrorMessage.resolves(undefined);
    await validateCurrentFile(fakeAuth(async () => { throw new AuthRequiredError('https://example.com/s.json', 401); }) as any)();
    assert.ok(!vscode.commands.executeCommand.called);
  });

  test('a 404 with no cache shows a plain load error, not a fallback', async () => {
    const doc = makeDoc('json', '{"$schema":"https://example.com/s.json","name":"Alice"}');
    activate(doc);
    await validateCurrentFile(fakeAuth(async () => { throw new HttpError(404, 'HTTP 404'); }) as any)();
    assert.ok(vscode.window.showErrorMessage.calledWithMatch(/Cannot load schema "s\.json"/));
  });

  test('[S04-SR-01][S04-SR-02] a transient failure falls back to a cached copy and warns', async () => {
    const doc = makeDoc('json', '{"$schema":"https://example.com/s.json","name":"Alice"}');
    activate(doc);
    const cache = { readCached: () => '{"type":"object","properties":{"name":{"type":"string"}}}' };
    await validateCurrentFile(
      fakeAuth(async () => { throw new HttpError(503, 'HTTP 503'); }) as any,
      cache as any,
    )();
    assert.ok(vscode.window.showWarningMessage.calledWithMatch(/is unreachable — validating against the last cached copy/));
    assert.ok(vscode.window.showInformationMessage.calledWithMatch(/is valid against/));
  });

  test('[S04-SR-03] a transient failure with nothing cached surfaces the load error', async () => {
    const doc = makeDoc('json', '{"$schema":"https://example.com/s.json","name":"Alice"}');
    activate(doc);
    const cache = { readCached: () => undefined };
    await validateCurrentFile(
      fakeAuth(async () => { throw new HttpError(503, 'HTTP 503'); }) as any,
      cache as any,
    )();
    assert.ok(vscode.window.showErrorMessage.calledWithMatch(/Cannot load schema/));
  });

  test('a local schema file that does not exist shows a load error', async () => {
    setConfig('json', 'schemas', [{ url: path.join(tmpDir, 'missing.json'), fileMatch: ['data.json'] }]);
    vscode.workspace.asRelativePath.callsFake(() => 'data.json');
    activate(makeDoc('json', '{"name":"Alice"}'));
    await validateCurrentFile(fakeAuth(async () => '{}') as any)();
    assert.ok(vscode.window.showErrorMessage.calledWithMatch(/Cannot load schema "missing\.json"/));
  });
});

// ── Data parse failures ────────────────────────────────────────────────────────

suite('[F03-FR-05] validateCurrentFile() — data parse failures', () => {
  test('invalid JSON data shows a parse error', async () => {
    const schemaFile = path.join(tmpDir, 's.json');
    fs.writeFileSync(schemaFile, '{"type":"object"}');
    setConfig('json', 'schemas', [{ url: schemaFile, fileMatch: ['data.json'] }]);
    vscode.workspace.asRelativePath.callsFake(() => 'data.json');
    activate(makeDoc('json', '{not valid json'));
    await validateCurrentFile(fakeAuth(async () => '{}') as any)();
    assert.ok(vscode.window.showErrorMessage.calledWithMatch(/Cannot parse data\.json/));
  });
});

// ── Schema document format (F03-FR-14) ──────────────────────────────────────────

suite('[F03-FR-14] validateCurrentFile() — schema document format', () => {
  test('loads and validates against a YAML-format schema file', async () => {
    const schemaFile = path.join(tmpDir, 'schema.yaml');
    fs.writeFileSync(schemaFile, 'type: object\nproperties:\n  name:\n    type: string\nrequired:\n  - name\n');
    setConfig('json', 'schemas', [{ url: schemaFile, fileMatch: ['data.json'] }]);
    vscode.workspace.asRelativePath.callsFake(() => 'data.json');
    activate(makeDoc('json', '{"name":"Alice"}'));
    await validateCurrentFile(fakeAuth(async () => '{}') as any)();
    assert.ok(vscode.window.showInformationMessage.calledWithMatch(/is valid against schema\.yaml/));
  });

  test('a schema file whose content does not parse shows a descriptive load error', async () => {
    const schemaFile = path.join(tmpDir, 'broken.json');
    fs.writeFileSync(schemaFile, '{ this is not json');
    setConfig('json', 'schemas', [{ url: schemaFile, fileMatch: ['data.json'] }]);
    vscode.workspace.asRelativePath.callsFake(() => 'data.json');
    activate(makeDoc('json', '{"name":"Alice"}'));
    await validateCurrentFile(fakeAuth(async () => '{}') as any)();
    assert.ok(vscode.window.showErrorMessage.calledWithMatch(/Cannot load schema "broken\.json": schema is not valid JSON/));
  });
});

// ── Inline binding key (F03-FR-18) ──────────────────────────────────────────────

suite('[F03-FR-18] validateCurrentFile() — the inline $schema binding key', () => {
  const uri = 'https://example.com/closed.json';
  const closed = { type: 'object', properties: { name: { type: 'string' } }, additionalProperties: false };

  test('a file bound inline to a closed schema validates cleanly (YAML)', async () => {
    activate(makeDoc('yaml', `$schema: ${uri}\nname: api\n`, '/ws/server.yaml'));
    vscode.workspace.asRelativePath.callsFake(() => 'server.yaml');
    await validateCurrentFile(fakeAuth(async () => JSON.stringify(closed)) as any)();
    assert.ok(vscode.window.showInformationMessage.calledWithMatch(/✓ server\.yaml is valid/));
  });

  test('a real extra property is still reported, and no fix offers to remove the binding', async () => {
    const recorded: any[] = [];
    const fixes = { record: (_uri: unknown, list: any[]) => { recorded.push(...list); } };
    activate(makeDoc('json', `{"$schema":"${uri}","name":"api","extra":1}`, '/ws/server.json'));
    vscode.workspace.asRelativePath.callsFake(() => 'server.json');
    await validateCurrentFile(fakeAuth(async () => JSON.stringify(closed)) as any, undefined, fixes as any)();
    const diags = validationDiagnostics.set.lastCall.args[1];
    assert.strictEqual(diags.length, 1);
    assert.ok(recorded.some(f => f.path?.includes('extra')));
    assert.ok(!recorded.some(f => f.path?.includes('$schema')));
  });
});

// ── TOML validation (F11-FR-06) ─────────────────────────────────────────────────

suite('[F11-FR-06] validateCurrentFile() — TOML', () => {
  const tomlUri = 'https://example.com/s.json';

  test('validates a valid TOML file against its inline $schema', async () => {
    const doc = makeDoc('toml', `"$schema" = "${tomlUri}"\nname = "Alice"\n`, '/ws/config.toml');
    activate(doc);
    vscode.workspace.asRelativePath.callsFake(() => 'config.toml');
    const schema = { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] };
    await validateCurrentFile(fakeAuth(async () => JSON.stringify(schema)) as any)();
    assert.ok(vscode.window.showInformationMessage.calledWithMatch(/✓ config\.toml is valid/));
  });

  test('[F11-AC-8] treats TOML native dates as strings so date fields validate', async () => {
    const doc = makeDoc('toml', `"$schema" = "${tomlUri}"\ncreated = 2020-01-02T03:04:05Z\n`, '/ws/config.toml');
    activate(doc);
    vscode.workspace.asRelativePath.callsFake(() => 'config.toml');
    const schema = { type: 'object', properties: { created: { type: 'string' } } };
    await validateCurrentFile(fakeAuth(async () => JSON.stringify(schema)) as any)();
    assert.ok(vscode.window.showInformationMessage.calledWithMatch(/is valid/));
  });

  test('reports invalid TOML data as a parse error', async () => {
    const doc = makeDoc('toml', `"$schema" = "${tomlUri}"\nbroken = = =\n`, '/ws/config.toml');
    activate(doc);
    vscode.workspace.asRelativePath.callsFake(() => 'config.toml');
    await validateCurrentFile(fakeAuth(async () => '{"type":"object"}') as any)();
    assert.ok(vscode.window.showErrorMessage.calledWithMatch(/Cannot parse config\.toml/));
  });

  test('[F11-FR-08] sets diagnostics when TOML data violates the schema', async () => {
    const doc = makeDoc('toml', `"$schema" = "${tomlUri}"\nname = 5\n`, '/ws/config.toml');
    activate(doc);
    vscode.workspace.asRelativePath.callsFake(() => 'config.toml');
    const schema = { type: 'object', properties: { name: { type: 'string' } } };
    await validateCurrentFile(fakeAuth(async () => JSON.stringify(schema)) as any)();
    assert.ok(validationDiagnostics.set.calledWith(doc.uri));
  });
});

// ── Schema compile failures ─────────────────────────────────────────────────────

suite('validateCurrentFile() — schema compile failures', () => {
  test('an invalid schema shows a compile error', async () => {
    const schemaFile = path.join(tmpDir, 's.json');
    fs.writeFileSync(schemaFile, '{"type":"not-a-real-type"}');
    setConfig('json', 'schemas', [{ url: schemaFile, fileMatch: ['data.json'] }]);
    vscode.workspace.asRelativePath.callsFake(() => 'data.json');
    activate(makeDoc('json', '{"name":"Alice"}'));
    await validateCurrentFile(fakeAuth(async () => '{}') as any)();
    assert.ok(vscode.window.showErrorMessage.calledWithMatch(/Cannot compile schema/));
  });
});

// ── Successful validation ───────────────────────────────────────────────────────

suite('[F03-FR-06][F03-FR-07] validateCurrentFile() — validation outcomes', () => {
  test('shows a success message when the data is valid', async () => {
    const doc = makeDoc('json', '{"$schema":"https://example.com/s.json","name":"Alice"}');
    activate(doc);
    const schema = { type: 'object', properties: { name: { type: 'string' } } };
    await validateCurrentFile(fakeAuth(async () => JSON.stringify(schema)) as any)();
    assert.ok(vscode.window.showInformationMessage.calledWithMatch(/✓ data\.json is valid against s\.json/));
    assert.ok(!validationDiagnostics.set.called);
  });

  test('[F03-FR-08] sets diagnostics and shows an error count when invalid', async () => {
    const doc = makeDoc('json', '{"$schema":"https://example.com/s.json","name":123}');
    activate(doc);
    const schema = { type: 'object', properties: { name: { type: 'string' } } };
    await validateCurrentFile(fakeAuth(async () => JSON.stringify(schema)) as any)();
    assert.ok(vscode.window.showErrorMessage.calledWithMatch(/✗ 1 validation error in data\.json/));
    assert.ok(validationDiagnostics.set.calledWith(doc.uri));
    const diags = validationDiagnostics.set.firstCall.args[1];
    assert.strictEqual(diags.length, 1);
    assert.match(diags[0].message, /\/name:/);
  });

  test('[F03-FR-08] tags each diagnostic with source "JSON Schema"', async () => {
    const doc = makeDoc('json', '{"$schema":"https://example.com/s.json","name":123}');
    activate(doc);
    const schema = { type: 'object', properties: { name: { type: 'string' } } };
    await validateCurrentFile(fakeAuth(async () => JSON.stringify(schema)) as any)();
    const diags = validationDiagnostics.set.firstCall.args[1];
    assert.strictEqual(diags[0].source, 'JSON Schema');
  });

  test('[F03-FR-15] enforces a 2020-12-only keyword (prefixItems) via the matching dialect', async () => {
    // A draft-07 Ajv would silently ignore prefixItems and pass this data.
    setConfig('json', 'schemas', [{ url: 'https://example.com/s.json', fileMatch: ['data.json'] }]);
    vscode.workspace.asRelativePath.callsFake(() => 'data.json');
    activate(makeDoc('json', '[123]', '/ws/data.json'));
    const schema = {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'array',
      prefixItems: [{ type: 'string' }],
      items: false,
    };
    await validateCurrentFile(fakeAuth(async () => JSON.stringify(schema)) as any)();
    assert.ok(validationDiagnostics.set.calledWith((vscode.window.activeTextEditor as any).document.uri));
    assert.ok(vscode.window.showErrorMessage.calledWithMatch(/validation error/));
  });

  test('[F03-FR-09] clears prior diagnostics before re-validating', async () => {
    const doc = makeDoc('json', '{"$schema":"https://example.com/s.json","name":"Alice"}');
    activate(doc);
    const schema = { type: 'object', properties: { name: { type: 'string' } } };
    await validateCurrentFile(fakeAuth(async () => JSON.stringify(schema)) as any)();
    assert.ok(validationDiagnostics.delete.calledWith(doc.uri));
  });

  test('pluralises the error count message for multiple errors', async () => {
    const doc = makeDoc('json', '{"$schema":"https://example.com/s.json","name":123,"age":"old"}');
    activate(doc);
    const schema = {
      type: 'object',
      properties: { name: { type: 'string' }, age: { type: 'number' } },
    };
    await validateCurrentFile(fakeAuth(async () => JSON.stringify(schema)) as any)();
    assert.ok(vscode.window.showErrorMessage.calledWithMatch(/✗ 2 validation errors in data\.json/));
  });

  test('locates the diagnostic range at the offending key', async () => {
    const text = '{"$schema":"https://example.com/s.json",\n  "name": 123\n}';
    const doc = makeDoc('json', text);
    activate(doc);
    const schema = { type: 'object', properties: { name: { type: 'string' } } };
    await validateCurrentFile(fakeAuth(async () => JSON.stringify(schema)) as any)();
    const diags = validationDiagnostics.set.firstCall.args[1];
    assert.strictEqual(diags[0].range.startLine, 1);
  });

  test('locates a purely numeric (array-index) instancePath at the offending element', async () => {
    const doc = makeDoc('json', '{"$schema":"https://example.com/s.json"}\n[1,2,"x"]'.split('\n')[1], '/ws/data.json');
    activate(doc);
    // Bind externally since the data root is an array and has no room for $schema.
    setConfig('json', 'schemas', [{ url: 'https://example.com/s.json', fileMatch: ['data.json'] }]);
    vscode.workspace.asRelativePath.callsFake(() => 'data.json');
    const schema = { type: 'array', items: { type: 'number' } };
    await validateCurrentFile(fakeAuth(async () => JSON.stringify(schema)) as any)();
    const diags = validationDiagnostics.set.firstCall.args[1];
    // The AST locator resolves /2 to the `"x"` element of `[1,2,"x"]`.
    assert.strictEqual(diags[0].range.startLine, 0);
    assert.strictEqual(diags[0].range.startChar, 5);
    assert.strictEqual(diags[0].range.endLine, 0);
    assert.strictEqual(diags[0].range.endChar, 8);
  });

  test('falls back to a (0,0)-(0,0) range for a root-level error', async () => {
    const doc = makeDoc('json', '{"$schema":"https://example.com/s.json"}');
    activate(doc);
    const schema = { type: 'object', required: ['name'] };
    await validateCurrentFile(fakeAuth(async () => JSON.stringify(schema)) as any)();
    const diags = validationDiagnostics.set.firstCall.args[1];
    assert.strictEqual(diags[0].range.startLine, 0);
    assert.strictEqual(diags[0].range.startChar, 0);
  });
});

// ── Data format handling ────────────────────────────────────────────────────────

suite('[F03-FR-10][F03-FR-11][F03-FR-12] validateCurrentFile() — data formats', () => {
  const objSchema = { type: 'object', properties: { name: { type: 'string' } } };

  test('validates a YAML document', async () => {
    activate(makeDoc('yaml', '$schema: https://example.com/s.json\nname: Alice\n'));
    await validateCurrentFile(fakeAuth(async () => JSON.stringify(objSchema)) as any)();
    assert.ok(vscode.window.showInformationMessage.calledWithMatch(/is valid/));
  });

  test('validates a JSONC document with comments stripped', async () => {
    activate(makeDoc('jsonc', '// leading comment\n{"$schema":"https://example.com/s.json","name":"Alice"}'));
    await validateCurrentFile(fakeAuth(async () => JSON.stringify(objSchema)) as any)();
    assert.ok(vscode.window.showInformationMessage.calledWithMatch(/is valid/));
  });

  test('[F03-FR-13] validates each line of a JSONL document independently', async () => {
    setConfig('json', 'schemas', [{ url: 'https://example.com/s.json', fileMatch: ['data.jsonl'] }]);
    vscode.workspace.asRelativePath.callsFake(() => 'data.jsonl');
    activate(makeDoc('jsonl', '{"name":"Alice"}\n{"name":42}', '/ws/data.jsonl'));
    await validateCurrentFile(fakeAuth(async () => JSON.stringify(objSchema)) as any)();
    const diags = validationDiagnostics.set.firstCall.args[1];
    // Only the second line (name: 42) is invalid.
    assert.strictEqual(diags.length, 1);
  });
});

// ── Remote / local schema resolution ────────────────────────────────────────────

suite('validateCurrentFile() — schema path resolution', () => {
  test('loads a local schema resolved relative to the workspace folder', async () => {
    const schemaFile = path.join(tmpDir, 's.json');
    fs.writeFileSync(schemaFile, '{"type":"object","properties":{"name":{"type":"string"}}}');
    setConfig('json', 'schemas', [{ url: './s.json', fileMatch: ['data.json'] }]);
    vscode.workspace.asRelativePath.callsFake(() => 'data.json');
    vscode.workspace.getWorkspaceFolder.returns({ uri: { fsPath: tmpDir } });
    activate(makeDoc('json', '{"name":"Alice"}'));
    await validateCurrentFile(fakeAuth(async () => '{}') as any)();
    assert.ok(vscode.window.showInformationMessage.calledWithMatch(/is valid/));
  });

  test('loads a local schema referenced by a file:// URI', async () => {
    const schemaFile = path.join(tmpDir, 's.json');
    fs.writeFileSync(schemaFile, '{"type":"object","properties":{"name":{"type":"string"}}}');
    setConfig('json', 'schemas', [{ url: `file://${schemaFile}`, fileMatch: ['data.json'] }]);
    vscode.workspace.asRelativePath.callsFake(() => 'data.json');
    activate(makeDoc('json', '{"name":"Alice"}'));
    await validateCurrentFile(fakeAuth(async () => '{}') as any)();
    assert.ok(vscode.window.showInformationMessage.calledWithMatch(/is valid/));
  });

  test('[F04-FR-04] an inline $schema is used when no external binding exists', async () => {
    activate(makeDoc('json', '{"$schema":"https://example.com/s.json","name":"Alice"}'));
    const schema = { type: 'object', properties: { name: { type: 'string' } } };
    await validateCurrentFile(fakeAuth(async () => JSON.stringify(schema)) as any)();
    assert.ok(vscode.window.showInformationMessage.calledWithMatch(/is valid against s\.json/));
  });
});

// ── Native (auto) binding fallback (F03-FR-16 / F04-FR-15) ──────────────────────

suite('[F03-FR-16] validateCurrentFile() — auto-bound (native) schema', () => {
  test('validates against a natively-resolved schema when nothing is explicitly bound', async () => {
    // No inline $schema, no settings binding — but VS Code resolves one natively.
    const doc = makeDoc('json', '{"name":"Alice"}', '/ws/.commitlintrc.json');
    activate(doc);
    const schema = { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] };
    const detectNative = () => ({ url: 'https://example.com/commitlint.json', origin: 'catalog' as const });
    await validateCurrentFile(
      fakeAuth(async () => JSON.stringify(schema)) as any,
      undefined,
      undefined,
      detectNative,
    )();
    assert.ok(vscode.window.showInformationMessage.calledWithMatch(/is valid against commitlint\.json/));
    assert.ok(!vscode.window.showWarningMessage.calledWithMatch(/No schema bound/));
  });

  test('still reports "no schema bound" when there is neither a binding nor a native match', async () => {
    const doc = makeDoc('json', '{"name":"Alice"}');
    activate(doc);
    vscode.window.showWarningMessage.resolves(undefined);
    const detectNative = () => undefined;
    await validateCurrentFile(
      fakeAuth(async () => '{}') as any,
      undefined,
      undefined,
      detectNative,
    )();
    assert.ok(vscode.window.showWarningMessage.calledWithMatch(/No schema bound to data\.json/));
  });

  test('an explicit inline $schema takes precedence over a native match', async () => {
    const doc = makeDoc('json', '{"$schema":"https://example.com/inline.json","name":"Alice"}');
    activate(doc);
    const schema = { type: 'object', properties: { name: { type: 'string' } } };
    const detectNative = () => ({ url: 'https://example.com/native.json', origin: 'catalog' as const });
    await validateCurrentFile(
      fakeAuth(async () => JSON.stringify(schema)) as any,
      undefined,
      undefined,
      detectNative,
    )();
    assert.ok(vscode.window.showInformationMessage.calledWithMatch(/is valid against inline\.json/));
  });
});

// ── Workspace trust (S02) ──────────────────────────────────────────────────────

suite('[S02-SR-07] validateCurrentFile() — permitted in untrusted workspaces', () => {
  test('validation runs and reports results with the workspace untrusted', async () => {
    (vscode.workspace as any).isTrusted = false; // Restricted Mode
    const doc = makeDoc('json', '{"$schema":"https://example.com/s.json","name":"Alice"}');
    activate(doc);
    const schema = { type: 'object', properties: { name: { type: 'string' } } };
    await validateCurrentFile(fakeAuth(async () => JSON.stringify(schema)) as any)();
    // AJV validation needs no Python subprocess, so trust must not gate it.
    assert.ok(vscode.window.showInformationMessage.calledWithMatch(/is valid against s\.json/));
  });
});

// ── Quick-fix recording (F21) ──────────────────────────────────────────────────

suite('[F21-FR-09] validateCurrentFile() — records quick fixes', () => {
  function recorder() {
    const calls: { fixes: any[] }[] = [];
    return { calls, record: (_uri: any, fixes: any[]) => calls.push({ fixes }) };
  }

  test('[F21-FR-07] records fixes for the errors on an invalid JSON document', async () => {
    const doc = makeDoc('json', '{"$schema":"https://example.com/s.json"}');
    activate(doc);
    const schema = { type: 'object', required: ['name'], properties: { name: { type: 'string' } } };
    const fixes = recorder();
    await validateCurrentFile(fakeAuth(async () => JSON.stringify(schema)) as any, undefined, fixes as any)();
    assert.strictEqual(fixes.calls.length, 1);
    assert.ok(fixes.calls[0].fixes.some((f: any) => f.kind === 'add-required'));
  });

  test('records an empty list (clearing) when the document is valid', async () => {
    const doc = makeDoc('json', '{"$schema":"https://example.com/s.json","name":"Alice"}');
    activate(doc);
    const schema = { type: 'object', properties: { name: { type: 'string' } } };
    const fixes = recorder();
    await validateCurrentFile(fakeAuth(async () => JSON.stringify(schema)) as any, undefined, fixes as any)();
    assert.strictEqual(fixes.calls.length, 1);
    assert.deepStrictEqual(fixes.calls[0].fixes, []);
  });

  test('[F21-FR-10] records fixes for a YAML document', async () => {
    activate(makeDoc('yaml', '$schema: https://example.com/s.json\n'));
    const schema = { type: 'object', required: ['name'], properties: { name: { type: 'string' } } };
    const fixes = recorder();
    await validateCurrentFile(fakeAuth(async () => JSON.stringify(schema)) as any, undefined, fixes as any)();
    assert.deepStrictEqual(fixes.calls[0].fixes.map((f: any) => [f.kind, f.path, f.record]), [['add-required', ['name'], undefined]]);
    assert.strictEqual(validationDiagnostics.set.firstCall.args[1][0].code, '/');
  });

  test('[F21-FR-11] records fixes for a TOML document, located on the exact key', async () => {
    const text = '"$schema" = "https://example.com/s.json"\nport = 1\n\n[server]\nport = "80"\n';
    activate(makeDoc('toml', text, '/ws/data.toml'));
    const schema = { type: 'object', properties: { server: { type: 'object', properties: { port: { type: 'integer' } } } } };
    const fixes = recorder();
    await validateCurrentFile(fakeAuth(async () => JSON.stringify(schema)) as any, undefined, fixes as any)();
    assert.deepStrictEqual(fixes.calls[0].fixes.map((f: any) => [f.kind, f.path, f.value]), [['coerce-type', ['server', 'port'], 80]]);
    const [diag] = validationDiagnostics.set.firstCall.args[1];
    assert.strictEqual(diag.code, '/server/port');
    // The second `port`, under [server] — not the root one two lines above.
    assert.deepStrictEqual([diag.range.start.line, diag.range.start.character], [4, 0]);
  });

  test('[F21-FR-12] ties each JSONL fix and diagnostic to its record', async () => {
    setConfig('json', 'schemas', [{ url: 'https://example.com/s.json', fileMatch: ['data.jsonl'] }]);
    vscode.workspace.asRelativePath.callsFake(() => 'data.jsonl');
    const text = '{"age":"1"}\n{"age":2}\n\n{"age":"3"}\n[]\n';
    activate(makeDoc('jsonl', text, '/ws/data.jsonl'));
    const schema = { type: 'object', properties: { age: { type: 'integer' } } };
    const fixes = recorder();
    await validateCurrentFile(fakeAuth(async () => JSON.stringify(schema)) as any, undefined, fixes as any)();
    assert.deepStrictEqual(
      fixes.calls[0].fixes.map((f: any) => [f.kind, f.path, f.value, f.record]),
      [['coerce-type', ['age'], 1, 0], ['coerce-type', ['age'], 3, 2]],
    );
    const diags = validationDiagnostics.set.firstCall.args[1];
    assert.deepStrictEqual(diags.map((d: any) => d.code), ['#1/age', '#3/age', '#4/']);
    // Each diagnostic sits on its own record's line; a root error spans the record.
    assert.deepStrictEqual(diags.map((d: any) => d.range.start.line), [0, 3, 4]);
    assert.deepStrictEqual(
      [diags[1].range.start.character, diags[1].range.end.character],
      [1, 6],
    );
    assert.deepStrictEqual([diags[2].range.start.character, diags[2].range.end.character], [0, 2]);
  });
});

suite('[F03-FR-19] validateCurrentFile() — external $ref targets', () => {
  test('a local schema\'s relative $ref is read from beside it', async () => {
    fs.writeFileSync(path.join(tmpDir, 'defs.json'), JSON.stringify({ definitions: { n: { type: 'integer' } } }));
    const schemaFile = path.join(tmpDir, 'root.json');
    fs.writeFileSync(schemaFile, JSON.stringify({ properties: { a: { $ref: 'defs.json#/definitions/n' } } }));
    setConfig('json', 'schemas', [{ url: schemaFile, fileMatch: ['data.json'] }]);
    vscode.workspace.asRelativePath.callsFake(() => 'data.json');
    activate(makeDoc('json', '{"a":"x"}'));
    await validateCurrentFile(fakeAuth(async () => '{}') as any)();
    const diags = validationDiagnostics.set.lastCall.args[1];
    assert.strictEqual(diags.length, 1);
    assert.match(diags[0].message, /\/a: must be integer/);
  });

  test('a remote schema\'s relative $ref is fetched with the same credentials path', async () => {
    const fetched: string[] = [];
    const docs: Record<string, string> = {
      'https://s.example/root.json': JSON.stringify({ properties: { a: { $ref: 'n.json' } } }),
      'https://s.example/n.json': JSON.stringify({ type: 'integer' }),
    };
    activate(makeDoc('json', '{"$schema":"https://s.example/root.json","a":1}'));
    vscode.workspace.asRelativePath.callsFake(() => 'data.json');
    await validateCurrentFile(fakeAuth(async (url: string) => { fetched.push(url); return docs[url]; }) as any)();
    assert.deepStrictEqual(fetched, ['https://s.example/root.json', 'https://s.example/n.json']);
    assert.ok(vscode.window.showInformationMessage.calledWithMatch(/is valid/));
  });

  test('an unloadable reference is named in the compile error', async () => {
    const schemaFile = path.join(tmpDir, 'root.json');
    fs.writeFileSync(schemaFile, JSON.stringify({ $ref: 'gone.json' }));
    setConfig('json', 'schemas', [{ url: schemaFile, fileMatch: ['data.json'] }]);
    vscode.workspace.asRelativePath.callsFake(() => 'data.json');
    activate(makeDoc('json', '{}'));
    await validateCurrentFile(fakeAuth(async () => '{}') as any)();
    assert.ok(vscode.window.showErrorMessage.calledWithMatch(/Cannot compile schema: .*could not load: .*gone\.json/));
  });
});

suite('[F03-FR-21] validateCurrentFile() — multi-document YAML', () => {
  test('each document is validated, errors land in their own document, and no fixes are recorded', async () => {
    const recorded: any[] = [];
    const fixes = { record: (_uri: unknown, list: any[]) => { recorded.push(...list); } };
    const schemaFile = path.join(tmpDir, 's.json');
    fs.writeFileSync(schemaFile, JSON.stringify({ type: 'object', properties: { a: { type: 'integer' } } }));
    setConfig('yaml', 'schemas', { [schemaFile]: ['m.yaml'] });
    vscode.workspace.asRelativePath.callsFake(() => 'm.yaml');
    activate(makeDoc('yaml', 'a: 1\n---\na: x\n', '/ws/m.yaml'));
    await validateCurrentFile(fakeAuth(async () => '{}') as any, undefined, fixes as any)();
    const diags = validationDiagnostics.set.lastCall.args[1];
    assert.strictEqual(diags.length, 1);
    assert.strictEqual(diags[0].range.start.line, 2);
    assert.strictEqual(diags[0].code, undefined);
    assert.deepStrictEqual(recorded, []);
  });
});

suite('[F32-FR-08] validateCurrentFile() — the rule behind each diagnostic', () => {
  test('governingRuleFor returns the subschema holding the failing keyword, for that diagnostic only', async () => {
    const { governingRuleFor } = require('../../editor/ValidationManager');
    const doc = makeDoc('json', '{"$schema":"https://example.com/s.json","age":-1}');
    activate(doc);
    const schema = { type: 'object', properties: { age: { type: 'integer', minimum: 0, description: 'Years' } } };
    await validateCurrentFile(fakeAuth(async () => JSON.stringify(schema)) as any)();
    const [diagnostic] = validationDiagnostics.set.firstCall.args[1];
    assert.deepStrictEqual(JSON.parse(governingRuleFor(doc.uri, diagnostic)), schema.properties.age);
    const other = new vscode.Diagnostic(diagnostic.range, 'something else', 0);
    assert.strictEqual(governingRuleFor(doc.uri, other), undefined);
  });
});
