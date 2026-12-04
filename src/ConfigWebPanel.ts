import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as jsonc from 'jsonc-parser';
import { CONFIG_FILENAME, findConfigFile } from './PreviewWebPanel';
import { pickInspectValue } from './SchemaBindingManager';

const CONFIG_SCHEMA_URL =
  'https://raw.githubusercontent.com/coveooss/json-schema-for-humans/main/config_schema.json';

const SETTINGS_SECTION = 'jsonschema';
const SETTINGS_KEY = 'config';

// ---------------------------------------------------------------------------
// Settings-based configuration (F09-FR-01/12/13/14)
// ---------------------------------------------------------------------------

interface ScopeChoice {
  target: vscode.ConfigurationTarget;
  /** Resource used to resolve/write the WorkspaceFolder-scoped value. */
  scopeUri?: vscode.Uri;
}

/**
 * Mirrors the scope picker already used by Bind Schema… (SchemaBindingManager
 * .pickScope) — same three tiers, same "only show what applies" behaviour —
 * so choosing where `jsonschema.config` lives feels like the rest of the
 * extension (F09-FR-14).
 */
async function pickConfigScope(): Promise<ScopeChoice | undefined> {
  type ScopeItem = vscode.QuickPickItem & ScopeChoice;

  const activeUri = vscode.window.activeTextEditor?.document.uri;
  const folder = (activeUri && vscode.workspace.getWorkspaceFolder(activeUri))
    ?? vscode.workspace.workspaceFolders?.[0];

  const items: ScopeItem[] = [];

  if (folder) {
    items.push({
      label: '$(file-directory) Workspace Folder',
      description: '.vscode/settings.json',
      detail: `Saved in ${folder.name}'s .vscode/settings.json — scoped to this project`,
      target: vscode.ConfigurationTarget.WorkspaceFolder,
      scopeUri: folder.uri,
    });

    const wsFile = vscode.workspace.workspaceFile;
    if (wsFile) {
      items.push({
        label: '$(root-folder) Workspace',
        description: path.basename(wsFile.fsPath),
        detail: `Saved in ${path.basename(wsFile.fsPath)} — applies to all folders in this workspace`,
        target: vscode.ConfigurationTarget.Workspace,
        scopeUri: folder.uri,
      });
    }
  }

  items.push({
    label: '$(person) User',
    description: '~/.vscode/settings.json',
    detail: 'Saved in your global user settings — applies to all workspaces on this machine',
    target: vscode.ConfigurationTarget.Global,
  });

  if (items.length === 1) {return items[0];}

  return vscode.window.showQuickPick(items, {
    placeHolder: 'Where should jsonschema.config be edited?',
  });
}

/**
 * Ensures `jsonschema.config` has an own value at the chosen scope (seeding
 * `{}` if that scope has no value of its own yet — an inherited value from a
 * broader scope doesn't count, or seeding would silently create an unwanted
 * override), then opens that scope's settings file with the key revealed
 * (F09-FR-01).
 */
export async function configurePreview(): Promise<void> {
  const choice = await pickConfigScope();
  if (!choice) {return;}

  const cfg = vscode.workspace.getConfiguration(SETTINGS_SECTION, choice.scopeUri);
  const inspected = cfg.inspect<Record<string, unknown>>(SETTINGS_KEY);
  const ownValue = pickInspectValue(inspected, choice.target);
  if (ownValue === undefined) {
    await cfg.update(SETTINGS_KEY, {}, choice.target);
  }

  await vscode.commands.executeCommand(
    choice.target === vscode.ConfigurationTarget.Global
      ? 'workbench.action.openSettingsJson'
      : 'workbench.action.openWorkspaceSettingsFile',
    { revealSetting: { key: `${SETTINGS_SECTION}.${SETTINGS_KEY}` } }
  );
}

interface SchemaAssociation { url?: string; fileMatch?: string[] }

/**
 * Registers a `json.schemas` binding so VS Code's built-in JSON language
 * server provides autocomplete and validation when the config file is opened
 * directly (F09-FR-15). The binding is written to the settings of the folder
 * that holds the config file, and only that folder's own value is extended —
 * bindings inherited from User settings stay where they are rather than being
 * copied into the project. Skipped when a binding already covers the file at
 * any level.
 */
export async function ensureConfigSchemaBinding(filePath: string): Promise<void> {
  const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(filePath));
  if (!folder) {return;}

  const cfg = vscode.workspace.getConfiguration('json', folder.uri);
  const effective = cfg.get<SchemaAssociation[]>('schemas') ?? [];
  const covers = (s: SchemaAssociation) => Array.isArray(s?.fileMatch) && s.fileMatch.includes(CONFIG_FILENAME);
  if (Array.isArray(effective) && effective.some(covers)) {return;}

  const own = cfg.inspect<SchemaAssociation[]>('schemas')?.workspaceFolderValue;
  const next = [...(Array.isArray(own) ? own : []), { url: CONFIG_SCHEMA_URL, fileMatch: [CONFIG_FILENAME] }];
  await cfg.update('schemas', next, vscode.ConfigurationTarget.WorkspaceFolder);
}

/**
 * `text` with a `$schema` member added as the object's first key, or
 * `undefined` when it already has one or is not a JSON(C) object (F09-FR-16).
 * Only the inserted member is new text: the rest of the file — formatting,
 * key order, comments — is kept byte for byte.
 */
export function withSchemaField(text: string): string | undefined {
  const errors: jsonc.ParseError[] = [];
  const root = jsonc.parseTree(text, errors, { allowTrailingComma: true });
  if (!root || root.type !== 'object' || errors.length) {return undefined;}
  if (jsonc.findNodeAtLocation(root, ['$schema'])) {return undefined;}
  const indent = /\n([ \t]+)"/.exec(text)?.[1] ?? '  ';
  const edits = jsonc.modify(text, ['$schema'], CONFIG_SCHEMA_URL, {
    formattingOptions: { insertSpaces: !indent.includes('\t'), tabSize: indent.includes('\t') ? 1 : indent.length,
      eol: text.includes('\r\n') ? '\r\n' : '\n' },
    getInsertionIndex: () => 0,
  });
  return jsonc.applyEdits(text, edits);
}

/** Adds a `$schema` field to the config file if it doesn't already have one. */
function injectSchemaField(filePath: string): void {
  try {
    const updated = withSchemaField(fs.readFileSync(filePath, 'utf-8'));
    if (updated !== undefined) { fs.writeFileSync(filePath, updated, 'utf-8'); }
  } catch {
    // unreadable — leave as is
  }
}

function getConfigFilePath(): string {
  const existing = findConfigFile();
  if (existing) {return existing;}

  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (workspaceRoot) {
    return path.join(workspaceRoot, CONFIG_FILENAME);
  }
  throw new Error('No workspace folder is open. Please open a folder first.');
}

export async function openConfigFile(): Promise<void> {
  let filePath: string;
  try {
    filePath = getConfigFilePath();
  } catch (err) {
    vscode.window.showErrorMessage(String(err));
    return;
  }
  // Create-if-absent as one atomic step, not existsSync-then-write. The
  // check-then-act form is a TOCTOU race (CodeQL js/file-system-race): between
  // the check and the write, another window of this extension — or anything
  // else in the workspace — can create the file, and the write then silently
  // truncates whatever it holds. F09-FR-03 says opening an existing config
  // MUST NOT overwrite existing values, so losing a config the user had just
  // written is a correctness bug, not only a hardening one.
  //
  // `wx` fails with EEXIST instead of truncating, which makes the loser of the
  // race take the same path it would have taken had it seen the file all along.
  try {
    fs.writeFileSync(
      filePath,
      JSON.stringify({ $schema: CONFIG_SCHEMA_URL }, null, 2) + '\n',
      { encoding: 'utf-8', flag: 'wx' }
    );
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') { throw err; }
    injectSchemaField(filePath);
  }
  ensureConfigSchemaBinding(filePath).catch(() => { /* non-fatal */ });
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
  await vscode.window.showTextDocument(doc, { preview: false });
}
