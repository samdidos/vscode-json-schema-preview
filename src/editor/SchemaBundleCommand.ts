// F14 — the bundle/dereference command. Thin VS Code glue over the pure
// schemaBundler: mode picker, an auth/cache-backed async resolver, cancellable
// progress, and an untitled-editor result. The source file is never modified.
import * as vscode from 'vscode';
import { confirm } from './notify';
import { bundleSchema, dereferenceSchema } from '../core/schemaBundler';
import { parseSchemaText } from '../core/schemaPointer';
import { isJsonSchemaFile } from './schemaDocuments';
import { isYaml } from '../core/languages';
import { SchemaAuthManager, AuthRequiredError } from './SchemaAuthManager';
import { SchemaCache } from './SchemaCache';
import { makeResolver, trackProgress } from './schemaResolver';

type Mode = 'bundle' | 'dereference';

export function bundleSchemaCommand(auth: SchemaAuthManager, cache: SchemaCache) {
  return async (): Promise<void> => {
    const editor = vscode.window.activeTextEditor;
    if (!editor || !isJsonSchemaFile(editor.document)) {
      vscode.window.showInformationMessage('Open a JSON Schema file to bundle it.');
      return;
    }
    if (!vscode.workspace.isTrusted) {
      vscode.window.showWarningMessage('Schema bundling reads workspace files and the network, which is disabled in untrusted workspaces.');
      return;
    }
    const doc = editor.document;
    const root = parseSchemaText(doc.getText(), doc.languageId);
    if (root === undefined) {
      vscode.window.showErrorMessage('Cannot parse the schema file.');
      return;
    }

    const modePick = await vscode.window.showQuickPick(
      [
        { label: 'Bundle (refs → $defs)', detail: 'Pull external schemas into $defs and rewrite refs — round-trippable', id: 'bundle' as const },
        { label: 'Dereference (inline)', detail: 'Replace refs with their target inline — maximally portable; cycles kept as $defs refs', id: 'dereference' as const },
      ],
      { title: 'Bundle schema', placeHolder: 'Choose how to flatten the schema' },
    );
    if (!modePick) { return; }
    const mode: Mode = modePick.id;

    const resolve = makeResolver(auth, cache, doc.uri.fsPath);

    let result: { schema: unknown; strippedIds: string[] } | undefined;
    let failure: unknown;
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Bundling schema…', cancellable: true },
      async (progress, token) => {
        const tracked = trackProgress(resolve, progress, token);
        try {
          result = mode === 'bundle'
            ? await bundleSchema(root, tracked, { rootId: doc.uri.fsPath })
            : await dereferenceSchema(root, tracked);
        } catch (e) {
          failure = e;
        }
      },
    );

    if (failure) {
      if (failure instanceof AuthRequiredError) {
        await SchemaAuthManager.offerConfigureAuth('A referenced schema at', failure.url);
      } else if ((failure as Error).name === 'Canceled' || (failure as Error).message === 'Canceled') {
        /* user cancelled — no message */
      } else {
        vscode.window.showErrorMessage(`Bundling failed: ${(failure as Error).message}`);
      }
      return;
    }
    if (!result) { return; }

    const language = isYaml(doc.languageId) ? 'yaml' : 'json';
    const content = language === 'yaml'
      ? (await import('yaml')).stringify(result.schema)
      : JSON.stringify(result.schema, null, 2);
    const newDoc = await vscode.workspace.openTextDocument({ content, language });
    await vscode.window.showTextDocument(newDoc, vscode.ViewColumn.Beside);

    if (result.strippedIds.length) {
      vscode.window.showInformationMessage(
        `Schema ${mode === 'bundle' ? 'bundled' : 'dereferenced'}. Removed ${result.strippedIds.length} nested "$id" keyword(s) from inlined content to keep resolution unambiguous.`,
      );
    } else {
      confirm(`Schema ${mode === 'bundle' ? 'bundled' : 'dereferenced'}.`);
    }
  };
}
