// F15 — the diff command. Picks a baseline (Git HEAD via the built-in git
// extension API, a workspace file, or a remote URL through auth), runs the pure
// classifier, and shows the result as a read-only virtual Markdown document
// (spec Q1) plus a one-line summary notification.
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { diffSchemas, renderReport, summaryLine } from '../core/schemaDiff';
import { compatibilityVerdict, verdictVerb } from '../core/schemaCompat';
import { getAiEnabled } from './settings';
import { parseSchemaText } from '../core/schemaPointer';
import { isJsonSchemaFile } from './schemaDocuments';
import { SchemaAuthManager, AuthRequiredError } from './SchemaAuthManager';
import { getDiffDeep, getRemoteFetchTimeoutMs } from './settings';
import type { SchemaCache } from './SchemaCache';
import { deepDiffSchemas } from '../core/deepDiff';
import type { DiffEntry } from '../core/schemaDiff';
import { gitRepository, readAtHead, readFromDisk, sideResolver, type GitRepository, type RemoteText } from './deepDiffSides';

const SCHEME = 'jsonschema-diff';

/** Register the read-only report content provider and the diff command. */
export function registerSchemaDiff(context: vscode.ExtensionContext, auth: SchemaAuthManager, cache: SchemaCache): void {
  // Remote references prefer the cache, then fetch with stored credentials (F14-FR-04).
  const remote: RemoteText = async (url) => cache.readCached(url) ?? auth.fetchText(url, getRemoteFetchTimeoutMs());
  const reports = new Map<string, string>();
  let seq = 0;

  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, {
      provideTextDocumentContent: (uri: vscode.Uri) => reports.get(uri.toString()) ?? '',
    }),
    vscode.commands.registerCommand('jsonschema.diffSchema', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || !isJsonSchemaFile(editor.document)) {
        vscode.window.showInformationMessage('Open a JSON Schema file to diff it.');
        return;
      }
      const doc = editor.document;
      const newSchema = parseSchemaText(doc.getText(), doc.languageId);
      if (newSchema === undefined) {
        vscode.window.showErrorMessage('Cannot parse the current schema file.');
        return;
      }

      const baseline = await pickBaseline(doc, auth);
      if (!baseline) { return; }
      const oldSchema = parseSchemaText(baseline.text, doc.languageId);
      if (oldSchema === undefined) {
        vscode.window.showErrorMessage(`Cannot parse the baseline schema (${baseline.label}).`);
        return;
      }

      let entries: DiffEntry[];
      if (getDiffDeep()) {
        // F15-FR-14 — each side's external references resolve where that side
        // lives: the current schema beside it on disk, the baseline at its source.
        try {
          entries = await deepDiffSchemas(
            { schema: oldSchema, rootId: baseline.rootId, resolve: sideResolver(baseline.rootId, baseline.readLocal, remote) },
            { schema: newSchema, rootId: doc.uri.fsPath, resolve: sideResolver(doc.uri.fsPath, readFromDisk, remote) },
          );
        } catch (e) {
          vscode.window.showErrorMessage(`Cannot resolve the schemas' references: ${(e as Error).message}`);
          return;
        }
      } else {
        entries = diffSchemas(oldSchema, newSchema);
      }
      if (entries.length === 0) {
        vscode.window.showInformationMessage(`No structural changes between ${baseline.label} and the current schema.`);
        return;
      }

      const header = `${path.basename(doc.uri.fsPath)} vs ${baseline.label}`;
      const content = renderReport(entries, header);
      const uri = vscode.Uri.parse(`${SCHEME}:Schema Diff ${++seq}.md`);
      reports.set(uri.toString(), content);

      // F26: lead the summary with the backward-compatibility verdict, using the
      // same pure verdict the CLI gate uses so the editor and CI never disagree.
      const verb = verdictVerb(compatibilityVerdict(entries));
      // F32-FR-12 — the diff is computed here, deterministically; the model
      // only narrates it, so the action is offered from the result and only
      // when assistance is enabled.
      const actions = getAiEnabled() ? ['Open report', 'Migration notes (AI)'] : ['Open report'];
      const action = await vscode.window.showInformationMessage(
        `Schema diff — ${verb}: ${summaryLine(entries)}.`,
        ...actions,
      );
      if (action === 'Open report') {
        const reportDoc = await vscode.workspace.openTextDocument(uri);
        await vscode.window.showTextDocument(reportDoc, { preview: true });
      } else if (action === 'Migration notes (AI)') {
        await vscode.commands.executeCommand(
          'jsonschema.ai.migrationNotes', content, verb, path.basename(doc.uri.fsPath),
        );
      }
    }),
  );
}

interface Baseline {
  text: string;
  label: string;
  /** The baseline's own id, which its relative references resolve against (F15-FR-14). */
  rootId: string;
  /** How the baseline's local references are read: at Git HEAD, or from disk. */
  readLocal: (absPath: string) => Promise<string>;
}

async function pickBaseline(doc: vscode.TextDocument, auth: SchemaAuthManager): Promise<Baseline | undefined> {
  const repo = await gitRepository(doc.uri);
  const headText = repo ? await gitHeadContent(repo, doc) : undefined;

  type Item = vscode.QuickPickItem & { id: 'head' | 'file' | 'url' };
  const items: Item[] = [];
  if (headText !== undefined) {
    items.push({ label: '$(git-commit) Git HEAD', description: 'the last committed version of this file', id: 'head' });
  }
  items.push(
    { label: '$(file) Workspace file…', description: 'pick another schema file to compare against', id: 'file' },
    { label: '$(globe) Remote URL…', description: 'fetch a published schema to compare against', id: 'url' },
  );

  const pick = await vscode.window.showQuickPick(items, { title: 'Diff against which baseline?' });
  if (!pick) { return undefined; }

  if (pick.id === 'head') {
    return { text: headText!, label: 'Git HEAD', rootId: doc.uri.fsPath, readLocal: readAtHead(repo!) };
  }
  if (pick.id === 'file') {
    const uris = await vscode.window.showOpenDialog({
      canSelectMany: false,
      filters: { 'JSON Schema': ['json', 'yaml', 'yml'] },
      title: 'Select the baseline schema',
    });
    if (!uris?.length) { return undefined; }
    try {
      return {
        text: fs.readFileSync(uris[0].fsPath, 'utf-8'), label: path.basename(uris[0].fsPath),
        rootId: uris[0].fsPath, readLocal: readFromDisk,
      };
    } catch (e) {
      vscode.window.showErrorMessage(`Cannot read baseline: ${(e as Error).message}`);
      return undefined;
    }
  }
  // Remote URL
  const url = await vscode.window.showInputBox({
    title: 'Baseline schema URL',
    placeHolder: 'https://example.com/schema.json',
    prompt: 'Enter the URL of the published schema to compare against',
  });
  if (!url) { return undefined; }
  try {
    const text = await auth.fetchText(url.trim(), getRemoteFetchTimeoutMs());
    return { text, label: SchemaAuthManager.hostOf(url), rootId: url.trim(), readLocal: readFromDisk };
  } catch (e) {
    if (e instanceof AuthRequiredError) {
      await SchemaAuthManager.offerConfigureAuth('Baseline at', e.url);
    } else {
      vscode.window.showErrorMessage(`Cannot fetch baseline: ${(e as Error).message}`);
    }
    return undefined;
  }
}

/**
 * The file's content at Git HEAD via the built-in git extension API (F15-FR-03),
 * or undefined when git or a committed version is unavailable (option hidden).
 */
async function gitHeadContent(repo: GitRepository, doc: vscode.TextDocument): Promise<string | undefined> {
  try {
    return await repo.show('HEAD', doc.uri.fsPath);
  } catch {
    return undefined;
  }
}
