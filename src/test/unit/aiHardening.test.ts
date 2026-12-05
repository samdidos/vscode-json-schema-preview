import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscodeMock from '../mocks/vscode';

const { acquireModel, isFatalRequestError, resetModelChoice } = require('../../editor/ai/model');
const { aiCommands, filterByExpectation } = require('../../editor/ai/commands');
const { getAiEnabled } = require('../../editor/settings');
const { runVerifiedGeneration } = require('../../core/ai/verify');
const { tooLargeToSend, explainDiagnosticPrompt, describePropertiesPrompt, MAX_CHARS } = require('../../core/ai/prompts');
const { extractJson } = require('../../core/ai/extract');
const { governingSubschema, subschemaAround } = require('../../core/ai/context');

const ROOT = path.join(__dirname, '..', '..', '..');

setup(() => { vscodeMock.resetAll(); resetModelChoice(); });

const command = (id: string) =>
  (aiCommands() as Array<[string, (...args: unknown[]) => Promise<void>]>).find(([name]) => name === id)![1];

/** A model that records every prompt and answers with `reply`. */
function model(reply: string | (() => string), extra: Record<string, unknown> = {}) {
  const prompts: string[] = [];
  return {
    prompts,
    id: 'm1', family: 'fam', name: 'Model One', vendor: 'v',
    ...extra,
    sendRequest: async (messages: Array<{ content: string }>) => {
      prompts.push(messages[0].content);
      const text = typeof reply === 'function' ? reply() : reply;
      return { text: (async function* () { yield text; })() };
    },
  };
}

function editorFor(text: string, languageId = 'json', fsPath = '/w/a.schema.json') {
  const document = {
    languageId,
    uri: { path: fsPath, fsPath, toString: () => `file://${fsPath}` },
    getText: (range?: { startLine: number; startChar: number; endLine: number; endChar: number }) => {
      if (!range) { return text; }
      const lines = text.split('\n');
      const offset = (l: number, c: number) => lines.slice(0, l).reduce((n, x) => n + x.length + 1, 0) + c;
      return text.slice(offset(range.startLine, range.startChar), offset(range.endLine, range.endChar));
    },
    positionAt: (offset: number) => {
      const before = text.slice(0, offset).split('\n');
      return new vscodeMock.Position(before.length - 1, before[before.length - 1].length);
    },
    offsetAt: (p: { line: number; character: number }) =>
      text.split('\n').slice(0, p.line).reduce((n, x) => n + x.length + 1, 0) + p.character,
  };
  vscodeMock.window.activeTextEditor = { document, selection: { active: new vscodeMock.Position(0, 0) } };
  return document;
}

suite('[S20-SR-01] only the user can opt in to AI assistance', () => {
  test('a workspace or folder value cannot enable it; the user setting can', () => {
    vscodeMock.setScopedConfig('jsonschema.ai', 'enabled', { workspace: true, workspaceFolder: [['/w', true]] });
    assert.strictEqual(getAiEnabled(), false);
    vscodeMock.setScopedConfig('jsonschema.ai', 'enabled', { global: true });
    assert.strictEqual(getAiEnabled(), true);
  });

  test('the manifest scopes the opt-in and the model choice to the application', () => {
    const props = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8')).contributes.configuration.properties;
    assert.strictEqual(props['jsonschema.ai.enabled'].scope, 'application');
    assert.strictEqual(props['jsonschema.ai.model'].scope, 'application');
    assert.match(props['jsonschema.ai.enabled'].markdownDescription, /workspace's settings cannot/);
  });
});

suite('[F32-FR-02] which model is used', () => {
  setup(() => vscodeMock.setConfig('jsonschema.ai', 'enabled', true));
  const two = () => [model('a', { id: 'alpha-1', family: 'alpha', name: 'Alpha' }), model('b', { id: 'beta-2', family: 'beta', name: 'Beta' })];

  test('the model jsonschema.ai.model names, matched in part and case-insensitively', async () => {
    vscodeMock.setScopedConfig('jsonschema.ai', 'model', { global: 'BETA' });
    vscodeMock.lm.selectChatModels.resolves(two());
    const access = await acquireModel();
    assert.strictEqual(await access.ask('p'), 'b');
    assert.strictEqual(vscodeMock.window.showQuickPick.callCount, 0);
  });

  test('several models and no preference: the user picks once per session', async () => {
    const models = two();
    vscodeMock.lm.selectChatModels.resolves(models);
    vscodeMock.window.showQuickPick.callsFake(async (items: Array<{ model: unknown }>) => items[1]);
    assert.strictEqual(await (await acquireModel()).ask('p'), 'b');
    assert.strictEqual(await (await acquireModel()).ask('p'), 'b');
    assert.strictEqual(vscodeMock.window.showQuickPick.callCount, 1);
  });

  test('an unmatched preference warns and falls back to asking; dismissing stops', async () => {
    vscodeMock.setScopedConfig('jsonschema.ai', 'model', { global: 'gamma' });
    vscodeMock.lm.selectChatModels.resolves(two());
    const access = await acquireModel();
    assert.strictEqual(access.ok, false);
    assert.match(access.message, /No language model was chosen/);
    assert.ok(vscodeMock.window.showWarningMessage.calledWithMatch(/jsonschema.ai.model "gamma"/));
  });
});

suite('[F32-FR-04] a cancelled or refused request is not retried', () => {
  test('isFatal ends the loop at once, flagged aborted', async () => {
    let calls = 0;
    const outcome = await runVerifiedGeneration({
      maxAttempts: 3,
      isFatal: () => true,
      generate: async () => { calls++; throw new Error('quota exceeded'); },
      verify: () => ({ ok: true, value: 'x' }),
    });
    assert.strictEqual(calls, 1);
    assert.strictEqual(outcome.aborted, true);
    assert.match(outcome.problems[0].message, /quota exceeded/);
  });

  test('isFatalRequestError: a cancelled token, a Canceled error or a LanguageModelError', () => {
    assert.ok(isFatalRequestError(new Error('x'), { isCancellationRequested: true }));
    assert.ok(isFatalRequestError(Object.assign(new Error('x'), { name: 'Canceled' })));
    assert.ok(!isFatalRequestError(new Error('transient')));
    class LanguageModelError extends Error {}
    (vscodeMock as unknown as Record<string, unknown>).LanguageModelError = LanguageModelError;
    try {
      assert.ok(isFatalRequestError(new LanguageModelError('no permission')));
    } finally {
      delete (vscodeMock as unknown as Record<string, unknown>).LanguageModelError;
    }
  });

  test('a failed one-shot request is reported, not thrown', async () => {
    vscodeMock.setConfig('jsonschema.ai', 'enabled', true);
    vscodeMock.lm.selectChatModels.resolves([{ ...model(''), sendRequest: async () => { throw new Error('offline'); } }]);
    await command('jsonschema.ai.migrationNotes')('report', 'breaking', 'a.json');
    assert.ok(vscodeMock.window.showWarningMessage.calledWithMatch(/request failed: offline/));
  });
});

suite('[F32-FR-13] what leaves the machine', () => {
  test('a document over the limit is refused before any model request', async () => {
    vscodeMock.setConfig('jsonschema.ai', 'enabled', true);
    const big = JSON.stringify({ type: 'object', description: 'x'.repeat(MAX_CHARS) });
    for (const id of ['jsonschema.ai.describeProperties', 'jsonschema.ai.enrichSchema']) {
      vscodeMock.lm.selectChatModels.resetHistory();
      editorFor(big);
      await command(id)();
      assert.strictEqual(vscodeMock.lm.selectChatModels.callCount, 0, id);
    }
    assert.ok(vscodeMock.window.showWarningMessage.calledWithMatch(/at most 24,000/));
    assert.strictEqual(tooLargeToSend('{}'), undefined);
  });

  test('a fence cannot be closed early by backticks in the schema', () => {
    const prompt: string = describePropertiesPrompt('{"description":"use ```rm -rf``` here"}', 'a.json');
    assert.ok(prompt.includes('````json\n'));
    assert.ok(prompt.trimEnd().endsWith('````'));
  });

  test('Explain sends the rule a lint finding sits in, not the whole document', async () => {
    vscodeMock.setConfig('jsonschema.ai', 'enabled', true);
    const m = model('It fails because the pattern is anchored.');
    vscodeMock.lm.selectChatModels.resolves([m]);
    const text = '{\n  "title": "Secret title",\n  "properties": {\n    "a": { "type": "string", "pattern": "^x" }\n  }\n}';
    editorFor(text);
    const at = text.indexOf('"pattern"');
    const diagnostic = new vscodeMock.Diagnostic(
      new vscodeMock.Range(new vscodeMock.Position(3, at - text.lastIndexOf('\n', at) - 1), new vscodeMock.Position(3, at - text.lastIndexOf('\n', at) + 8)),
      'unanchored', 1);
    diagnostic.source = 'jsonschema-lint';
    await command('jsonschema.ai.explainDiagnostic')(diagnostic);
    assert.strictEqual(m.prompts.length, 1);
    assert.ok(m.prompts[0].includes('{ "type": "string", "pattern": "^x" }'));
    assert.ok(!m.prompts[0].includes('Secret title'));
  });
});

suite('[F32-FR-08] the rule behind a finding', () => {
  test('governingSubschema takes the object holding the failing keyword', () => {
    const schema = { properties: { age: { type: 'integer', minimum: 0 } } };
    assert.deepStrictEqual(JSON.parse(governingSubschema(schema, '#/properties/age/minimum')), { type: 'integer', minimum: 0 });
    assert.strictEqual(governingSubschema(schema, '#/nope/x'), undefined);
  });

  test('subschemaAround finds the innermost object in JSON and YAML', () => {
    const json = '{ "a": { "b": { "type": "string" } } }';
    assert.strictEqual(subschemaAround(json, json.indexOf('"type"'), false), '{ "type": "string" }');
    const yaml = 'properties:\n  a:\n    type: string\n    pattern: "^x"\n';
    assert.deepStrictEqual(JSON.parse(subschemaAround(yaml, yaml.indexOf('pattern'), true)), { type: 'string', pattern: '^x' });
    assert.strictEqual(subschemaAround('a: [', 1, true), undefined);
  });

  test('a prompt without a rule says so instead of sending the document', () => {
    const prompt: string = explainDiagnosticPrompt({ message: 'm', value: '1', subschema: undefined, fileName: 'd.json' });
    assert.match(prompt, /rule behind it is not available/);
  });
});

suite('[F32-FR-06] extraction past brackets in prose', () => {
  test('a bracket before the JSON does not hide it', () => {
    const result = extractJson('Here is the schema [draft 1]:\n{"type": "object"}');
    assert.ok(result.ok);
    assert.deepStrictEqual(result.value, { type: 'object' });
  });
});

suite('[F32-FR-11] the sample gate uses the validation engine', () => {
  test('a 2020-12 schema is judged with its own dialect, formats asserted', () => {
    const schema = { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'array', prefixItems: [{ type: 'string' }], items: false };
    assert.deepStrictEqual(filterByExpectation([['a'], [1], ['a', 'b']], schema, false), [['a']]);
    const email = { type: 'string', format: 'email' };
    assert.deepStrictEqual(filterByExpectation(['a@b.c', 'nope'], email, false), ['a@b.c']);
  });
});

suite('[F32-FR-07][S20-SR-04] descriptions are written into the file as it is, after a preview', () => {
  test('only added descriptions are applied, with comments kept, as a confirmed edit', async () => {
    vscodeMock.setConfig('jsonschema.ai', 'enabled', true);
    const text = '# types\nproperties:\n  a:\n    type: string # keep\n';
    vscodeMock.lm.selectChatModels.resolves([model(JSON.stringify({ properties: { a: { type: 'string', description: 'The A.' } } }))]);
    editorFor(text, 'yaml', '/w/a.schema.yaml');
    await command('jsonschema.ai.describeProperties')();
    const edit = vscodeMock.workspace.applyEdit.firstCall?.args[0];
    assert.ok(edit, 'an edit was applied');
    const { newText, metadata } = edit.edits[0];
    assert.strictEqual(newText, '# types\nproperties:\n  a:\n    type: string # keep\n    description: The A.\n');
    assert.strictEqual(metadata.needsConfirmation, true);
  });
});
