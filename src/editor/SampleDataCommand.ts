// F16 — generate valid sample instances from a schema, in JSON, YAML, JSONL or
// a JSON array, each gated by the validator before it is shown — or invalid
// cases, each breaking one constraint, as a schema test suite (F16-FR-14..16).
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { isJsonSchemaFile } from './schemaDocuments';
import { languageForSchemaSource } from '../core/languages';
import { computeTargetId } from '../core/refTargets';
import { SchemaAuthManager } from './SchemaAuthManager';
import type { SchemaCache } from './SchemaCache';

export function registerGenerateSampleData(schemaCache: SchemaCache): vscode.Disposable {
  // ── Generate a valid sample instance from a schema (F16) ─────────────────
  // The optional `schemaSource` (absolute path or URL) serves the Bind
  // Schema… success-notification entry point (F16-FR-01), where the active
  // editor is the data file rather than the schema. Remote sources are read
  // from the local cache only (F16-NFR-01: no network beyond cached refs).
  return vscode.commands.registerCommand('jsonschema.generateSampleData', async (schemaSource?: string) => {
    const { parseSchemaText, parseRef, refKind, parseJsonPointer, resolvePointer } =
      await import('../core/schemaPointer');
    const { generateAndValidate } = await import('../core/sampleDataGenerator');

    let schemaText: string;
    let schemaLang: string;
    let baseRef: string;
    if (typeof schemaSource === 'string') {
      if (SchemaAuthManager.isRemoteUrl(schemaSource)) {
        const cached = schemaCache.readCached(schemaSource);
        if (cached === undefined) {
          const action = await vscode.window.showInformationMessage(
            'The bound schema is remote and not cached locally. Cache it first to generate sample data.',
            'Cache Schema Locally',
          );
          if (action === 'Cache Schema Locally') {
            await vscode.commands.executeCommand('jsonschema.cacheSchemaLocally', schemaSource);
          }
          return;
        }
        schemaText = cached;
      } else {
        try {
          schemaText = fs.readFileSync(schemaSource, 'utf-8');
        } catch {
          vscode.window.showErrorMessage(`Cannot read the schema file: ${schemaSource}`);
          return;
        }
      }
      schemaLang = languageForSchemaSource(schemaSource);
      baseRef = schemaSource;
    } else {
      const editor = vscode.window.activeTextEditor;
      if (!editor || !isJsonSchemaFile(editor.document)) {
        vscode.window.showInformationMessage('Open a JSON Schema file to generate sample data from it.');
        return;
      }
      schemaText = editor.document.getText();
      schemaLang = editor.document.languageId;
      baseRef = editor.document.uri.fsPath;
    }

    const root = parseSchemaText(schemaText, schemaLang);
    if (root === undefined) {
      vscode.window.showErrorMessage('Cannot parse the schema file.');
      return;
    }

    const format = await vscode.window.showQuickPick(
      [
        { label: 'JSON', id: 'json' as const },
        { label: 'YAML', id: 'yaml' as const },
        { label: 'JSONL (many instances)', id: 'jsonl' as const },
        { label: 'JSON array (many instances)', id: 'array' as const },
        { label: 'Invalid cases (schema test suite)', id: 'invalid' as const, description: 'each breaks exactly one constraint' },
      ],
      { title: 'Sample data format', placeHolder: 'Choose the output format' },
    );
    if (!format) { return; }

    // F16-FR-10 — bulk formats ask how many, then gate each instance
    // individually so nothing invalid is ever emitted.
    let count = 1;
    if (format.id === 'jsonl' || format.id === 'array') {
      const answer = await vscode.window.showInputBox({
        title: 'How many instances?',
        value: '10',
        validateInput: v => (/^\d+$/.test(v.trim()) && Number(v) > 0 && Number(v) <= 1000
          ? undefined
          : 'Enter a whole number between 1 and 1000.'),
      });
      if (!answer) { return; }
      count = Number(answer.trim());
    }

    // Ref resolver: local pointers resolve within the root schema; relative
    // and cached-remote refs are read best-effort (F16-FR-06). Relative refs
    // resolve against `baseRef` — a directory on disk, or the schema's own
    // URL when the root schema is remote — via the same target-id logic
    // F14's bundler uses (computeTargetId), so remote/relative resolution
    // behaves identically everywhere in the extension.
    const resolveRef = (ref: string): unknown => {
      const { uri, fragment } = parseRef(ref);
      const segments = parseJsonPointer(fragment);
      const kind = refKind(ref);
      if (kind === 'local') { return resolvePointer(root, segments); }
      const targetId = kind === 'remote' ? (uri || ref) : computeTargetId(uri, baseRef);
      let text: string | undefined;
      if (SchemaAuthManager.isRemoteUrl(targetId)) {
        text = schemaCache.readCached(targetId);
      } else {
        try { text = fs.readFileSync(targetId, 'utf-8'); } catch { text = undefined; }
      }
      if (text === undefined) { return undefined; }
      return resolvePointer(parseSchemaText(text, languageForSchemaSource(targetId)), segments);
    };

    let content: string;
    let language: string;
    if (format.id === 'invalid') {
      const { generateNegatives, negativeSuite } = await import('../core/negativeSamples');
      const negative = generateNegatives(root, { resolveRef });
      if (!negative.ok) {
        vscode.window.showErrorMessage(`Could not generate invalid samples: ${negative.errors.slice(0, 5).join('; ')}`);
        return;
      }
      if (!negative.cases.length) {
        vscode.window.showWarningMessage('No constraint of this schema can be broken in isolation, so no invalid case was generated.');
        return;
      }
      if (negative.skipped.length) {
        const shown = negative.skipped.slice(0, 3).map(k => `${k.keyword} at ${k.schemaPath}`).join(', ');
        vscode.window.showInformationMessage(
          `Skipped ${negative.skipped.length} constraint(s) that cannot be broken in isolation: ${shown}${negative.skipped.length > 3 ? ', …' : ''}.`,
        );
      }
      // The suite's `schema` resolves against the suite file: save it beside the schema.
      const schemaRef = SchemaAuthManager.isRemoteUrl(baseRef) ? baseRef : `./${path.basename(baseRef)}`;
      content = JSON.stringify(negativeSuite(schemaRef, negative.cases), null, 2);
      language = 'json';
    } else if (count > 1) {
      const { generateMany, renderJsonl } = await import('../core/sampleDataGenerator');
      const bulk = generateMany(root, count, { resolveRef });
      if (!bulk.instances.length) {
        vscode.window.showErrorMessage(
          `Could not generate valid sample data: ${bulk.errors.slice(0, 5).join('; ')}`,
        );
        return;
      }
      if (bulk.dropped) {
        vscode.window.showWarningMessage(
          `${bulk.dropped} of ${bulk.requested} generated instances did not validate and were dropped.`,
        );
      }
      content = format.id === 'jsonl'
        ? renderJsonl(bulk.instances)
        : JSON.stringify(bulk.instances, null, 2);
      language = format.id === 'jsonl' ? 'jsonl' : 'json';
    } else {
      const result = generateAndValidate(root, { resolveRef });
      if (!result.ok) {
        vscode.window.showErrorMessage(
          `Could not generate valid sample data: ${result.errors.slice(0, 5).join('; ')}`,
        );
        return;
      }
      content = format.id === 'yaml'
        ? (await import('yaml')).stringify(result.value)
        : JSON.stringify(result.value, null, 2);
      language = format.id === 'yaml' ? 'yaml' : 'json';
    }
    const newDoc = await vscode.workspace.openTextDocument({ content, language });
    await vscode.window.showTextDocument(newDoc, vscode.ViewColumn.Beside);
  });
}
