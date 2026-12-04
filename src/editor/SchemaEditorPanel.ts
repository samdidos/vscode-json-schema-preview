// Coverage excluded: this file creates a VS Code WebviewPanel and communicates
// with it via postMessage. Webview lifecycle and message-passing cannot be
// exercised in unit tests without a full VS Code UI harness.
// Covered by manual and end-to-end testing instead.
import * as vscode from 'vscode';
import { confirm } from './notify';
import * as path from 'path';
import { JE_PANEL_CSS, getNonce, sanitizeHtml, embedJson } from '../webview/webviewUtils';
import {
  SCHEMA_META, splitForForm, restoreHeld, schemaChanges, parseEditorSchema, applySchemaChanges,
  type HeldValue,
} from '../core/schemaEditorModel';

interface EditorSession {
  panel: vscode.WebviewPanel;
  /** The schema the form was last loaded from (or saved as). */
  loaded: unknown;
  /** Values the form cannot represent, kept aside untouched (F05-FR-10). */
  held: HeldValue[];
  /** Whether the form has edits not yet saved. */
  dirty: boolean;
}

// One panel per open schema file
const sessions = new Map<string, EditorSession>();

/** The schema as the editor buffer holds it — unsaved changes included (F05-FR-11). */
async function readSchema(uri: vscode.Uri, isYaml: boolean): Promise<unknown> {
  const doc = await vscode.workspace.openTextDocument(uri);
  const { schema, error } = parseEditorSchema(doc.getText(), isYaml);
  if (error !== undefined) { throw new Error(error); }
  return schema;
}

function loadInto(session: EditorSession, schema: unknown): unknown {
  const { form, held } = splitForForm(schema);
  session.loaded = schema;
  session.held = held;
  session.dirty = false;
  return form;
}

export async function openSchemaEditor(context: vscode.ExtensionContext, uri: vscode.Uri): Promise<void> {
  const filePath = uri.fsPath;
  const ext = path.extname(filePath).toLowerCase();
  const isYaml = ext === '.yaml' || ext === '.yml';

  let schema: unknown;
  try {
    schema = await readSchema(uri, isYaml);
  } catch (err) {
    vscode.window.showErrorMessage(`Could not read schema file: ${(err as Error).message}`);
    return;
  }

  const existing = sessions.get(filePath);
  if (existing) {
    // Reopening shows the file as it is now, unless the form holds unsaved edits.
    if (!existing.dirty) {
      const form = loadInto(existing, schema);
      void existing.panel.webview.postMessage({ type: 'load', form, held: existing.held.length });
    }
    existing.panel.reveal();
    return;
  }

  const panel = vscode.window.createWebviewPanel(
    'jsonschema-editor',
    `Edit: ${path.basename(filePath)}`,
    vscode.ViewColumn.One,
    {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'dist')],
      // Retained so in-progress, unsaved form edits survive the panel being hidden.
      retainContextWhenHidden: true,
    }
  );
  const session: EditorSession = { panel, loaded: undefined, held: [], dirty: false };
  const form = loadInto(session, schema);

  const jsonEditorUri = panel.webview.asWebviewUri(
    vscode.Uri.joinPath(context.extensionUri, 'dist', 'jsoneditor.js')
  );

  panel.webview.html = buildEditorPage(
    jsonEditorUri,
    form,
    session.held.length,
    path.basename(filePath),
    panel.webview.cspSource,
    getNonce(),
  );

  const messageSub = panel.webview.onDidReceiveMessage(async message => {
    if (message.type === 'dirty') {
      session.dirty = true;
    } else if (message.type === 'save') {
      try {
        await save(uri, isYaml, session, message.schema);
        confirm(`Saved ${path.basename(filePath)}`);
      } catch (err) {
        vscode.window.showErrorMessage(`Save failed: ${(err as Error).message}`);
      }
    } else if (message.type === 'openFile') {
      const doc = await vscode.workspace.openTextDocument(uri);
      vscode.window.showTextDocument(doc, { preview: false });
    }
  });

  panel.onDidDispose(() => {
    messageSub.dispose();
    sessions.delete(filePath);
  });
  sessions.set(filePath, session);
}

/**
 * Write the form back as an ordinary, undoable edit of the document — only the
 * keys that changed, so the rest of the file keeps its formatting and comments,
 * and unsaved changes made in the text editor are not overwritten (F05-FR-07/11).
 */
async function save(uri: vscode.Uri, isYaml: boolean, session: EditorSession, formValue: unknown): Promise<void> {
  const edited = restoreHeld(formValue, session.held);
  const changes = schemaChanges(session.loaded, edited);
  const doc = await vscode.workspace.openTextDocument(uri);
  if (changes.length) {
    const text = doc.getText();
    const next = applySchemaChanges(text, isYaml, changes);
    const edit = new vscode.WorkspaceEdit();
    edit.replace(uri, new vscode.Range(doc.positionAt(0), doc.positionAt(text.length)), next);
    if (!await vscode.workspace.applyEdit(edit)) { throw new Error('the editor refused the edit'); }
  }
  if (doc.isDirty) { await doc.save(); }
  session.loaded = edited;
  session.dirty = false;
}

// ---------------------------------------------------------------------------
// Webview HTML
// ---------------------------------------------------------------------------

const HELD_NOTE = 'N value(s) this form cannot show (such as a list of types, non-text enum values or a schema-valued additionalProperties) are kept exactly as they are.';

function heldNote(count: number): string {
  return count ? sanitizeHtml(HELD_NOTE.replace('N', String(count))) : '';
}

function buildEditorPage(
  jsonEditorUri: vscode.Uri,
  currentSchema: unknown,
  heldCount: number,
  filename: string,
  cspSource: string,
  nonce: string
): string {
  const safeFilename = sanitizeHtml(filename);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${cspSource} data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Edit: ${safeFilename}</title>
  <style>
    ${JE_PANEL_CSS}
    .header { display: flex; align-items: baseline; justify-content: space-between; margin-bottom: 4px; }
  </style>
</head>
<body>
  <div class="header">
    <h1>Edit Schema: <span style="font-weight:400;color:var(--text2)">${safeFilename}</span></h1>
    <button class="btn-file" title="Open raw JSON file in editor">Open file ↗</button>
  </div>
  <p class="subtitle">Common JSON Schema keywords. Save to write back to the file — the preview reloads automatically.</p>
  <p class="subtitle" id="held-note"${heldCount ? '' : ' hidden'}>${heldNote(heldCount)}</p>
  <div id="editor-container"></div>
  <div class="save-bar">
    <button class="btn-save">Save</button>
    <span class="save-hint">Writes to <code>${safeFilename}</code> · preview reloads on save</span>
  </div>

  <script nonce="${nonce}" src="${jsonEditorUri}"></script>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const schema   = ${embedJson(SCHEMA_META)};
    const initval  = ${embedJson(currentSchema)};

    const editor = new JSONEditor(document.getElementById('editor-container'), {
      schema,
      startval: initval,
      theme: 'barebones',
      iconlib: false,
      disable_edit_json: true,
      disable_properties: false,
      disable_collapse: false,
      no_additional_properties: false,
    });

    let ready = false;
    editor.on('ready', () => {
      document.getElementById('editor-container').classList.add('je-ready');
      ready = true;
    });
    editor.on('change', () => { if (ready) { vscode.postMessage({ type: 'dirty' }); } });

    window.addEventListener('message', event => {
      const message = event.data;
      if (message.type === 'load') {
        ready = false;
        editor.setValue(message.form);
        const note = document.getElementById('held-note');
        note.textContent = message.held ? ${embedJson(HELD_NOTE)}.replace('N', String(message.held)) : '';
        note.hidden = !message.held;
        setTimeout(() => { ready = true; }, 0);
      }
    });

    function saveSchema() {
      vscode.postMessage({ type: 'save', schema: editor.getValue() });
    }

    function openFile() {
      vscode.postMessage({ type: 'openFile' });
    }

    // Wire handlers via addEventListener — inline onclick attributes are blocked
    // by the nonce-based CSP (a nonce authorises <script> elements, not inline
    // event-handler attributes).
    document.querySelector('.btn-save').addEventListener('click', saveSchema);
    document.querySelector('.btn-file').addEventListener('click', openFile);
  </script>
</body>
</html>`;
}
