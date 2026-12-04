// F06 — infer a schema from the active data file (JSON, JSONC, JSONL, YAML or
// TOML) and open it beside the source, enriched with what the values reveal.
import * as vscode from 'vscode';
import { createSchema } from 'genson-js';
import { isYaml } from '../core/languages';
import { enrichInferredSchema } from '../core/inferenceEnrich';
import { META_SCHEMA } from '../core/draftMigration';

export function registerInferSchema(): vscode.Disposable {
  return vscode.commands.registerCommand('jsonschema.inferSchema', async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showInformationMessage('Open a JSON, JSONL, YAML or TOML file to generate a schema from it.');
      return;
    }

    const doc = editor.document;
    let data: unknown;
    try {
      const { stripJsoncComments, parseJsonl, isToml, parseToml } = await import('../core/languages');
      const text = doc.getText();
      if (isYaml(doc.languageId)) {
        const YAML = await import('yaml');
        data = YAML.parse(text);
      } else if (isToml(doc.languageId)) {
        // parseToml already normalises TOML dates to ISO strings so genson-js
        // infers them as { type: "string" } (F11-FR-10).
        data = parseToml(text);
      } else if (doc.languageId === 'jsonl') {
        data = parseJsonl(text);
      } else if (doc.languageId === 'jsonc') {
        data = JSON.parse(stripJsoncComments(text));
      } else {
        data = JSON.parse(text);
      }
    } catch (e) {
      vscode.window.showErrorMessage(`Cannot parse file: ${(e as Error).message}`);
      return;
    }

    // F06-FR-13/14 — structure first, then what only the values reveal.
    const schema = enrichInferredSchema(createSchema(data as object), data) as Record<string, unknown>;
    schema.$schema = META_SCHEMA['2020-12']; // F06-FR-09, same default as jstk infer

    const newDoc = await vscode.workspace.openTextDocument({
      content: JSON.stringify(schema, null, 2),
      language: 'json',
    });
    await vscode.window.showTextDocument(newDoc, vscode.ViewColumn.Beside);
    vscode.window.showInformationMessage(
      'Schema inferred — save the file and bind it to use it for validation.'
    );
  });
}
