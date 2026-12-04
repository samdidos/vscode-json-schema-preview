import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { modify, parseTree, Edit as JsoncEdit, FormattingOptions } from 'jsonc-parser';
import { isSupported, isYaml, isToml } from './languages';
import { inlineSchemaReference, yamlHasSyntaxErrors, tryParseToml, type InlineSchemaReference } from './inlineSchema';
import { schemaLabel } from './statusBarFormat';
import { isSchemaFileCandidate } from './workspaceValidation';
import type { CatalogEntry } from './schemaCatalog';
import {
  jsonValidationSources, catalogSources, matchNativeSchema, nativeSchemaLabel,
  type NativeSchemaSource,
} from './nativeSchema';

/** The slice of SchemaCatalogManager the binding manager depends on. */
interface CatalogPort {
  browse(fileName: string): Promise<string | undefined>;
  getCachedEntries?(): CatalogEntry[];
  warm?(): Promise<void>;
}

/** Sentinel scope value for an inline `$schema` binding (F10) — distinct from
 * `vscode.ConfigurationTarget`'s numeric values so it can flow through the
 * same scope-picker / bind pipeline without colliding with a real target. */
export const INLINE_SCOPE = 'inline' as const;
export type BindingTarget = vscode.ConfigurationTarget | typeof INLINE_SCOPE;

// ---------------------------------------------------------------------------
// Legacy session-binding cleanup
// These constants and the interface are kept only to clean up any temp bindings
// written by older versions of the extension. The session-binding feature has
// been removed; this code runs once on startup and is a no-op for new installs.
// ---------------------------------------------------------------------------

const TEMP_KEY = 'jsonschema.temporaryBindings';
const TEMP_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;

interface TempBindingRecord {
  relFile: string;
  schemaRef: string;
  isYaml: boolean;
  folderUri: string;
  addedAt?: number;
}

/**
 * Manages the status bar item and settings bindings that link JSON/YAML data
 * files to JSON Schema files for validation. Supports workspace-file, folder,
 * and user scope, local file paths, and remote URLs.
 */
export class SchemaBindingManager {
  private readonly statusBar: vscode.StatusBarItem;
  private readonly ctx: vscode.ExtensionContext;
  private readonly catalog?: CatalogPort;
  private catalogWarmStarted = false;

  constructor(
    context: vscode.ExtensionContext,
    catalog?: CatalogPort,
  ) {
    this.ctx = context;
    this.catalog = catalog;
    // F04-FR-16 — an explicit id keeps the user's "hide this entry" choice
    // stable, and `name` is what VS Code shows for it in the status bar's
    // right-click menu (without it both of our entries read "JSON Schema
    // Preview").
    this.statusBar = vscode.window.createStatusBarItem(
      'jsonschema.binding',
      vscode.StatusBarAlignment.Right,
      2,
    );
    this.statusBar.name = 'JSON Schema Binding';
    this.statusBar.command = 'jsonschema.bindToCurrentFile';
    context.subscriptions.push(this.statusBar);

    const refresh = () => this.refresh(vscode.window.activeTextEditor?.document);

    vscode.window.onDidChangeActiveTextEditor(e => this.refresh(e?.document), null, context.subscriptions);
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('json.schemas') || e.affectsConfiguration('yaml.schemas')) {
        refresh();
      }
    }, null, context.subscriptions);

    refresh();
  }

  // ---------------------------------------------------------------------------
  // Legacy cleanup (session bindings written by older extension versions)
  // ---------------------------------------------------------------------------

  async cleanupTemporaryBindings() {
    const temps = this.ctx.workspaceState.get<TempBindingRecord[]>(TEMP_KEY, []);
    if (!temps.length) {return;}

    const now = Date.now();
    const deferred: TempBindingRecord[] = [];

    for (const record of temps) {
      if (record.addedAt !== undefined && now - record.addedAt > TEMP_EXPIRY_MS) {continue;}

      const folder = vscode.workspace.workspaceFolders?.find(
        f => f.uri.toString() === record.folderUri
      );
      if (!folder) {
        deferred.push(record);
        continue;
      }

      await this.writeRemoveBinding(
        record.relFile, record.isYaml, folder.uri,
        vscode.ConfigurationTarget.WorkspaceFolder
      );
    }

    await this.ctx.workspaceState.update(TEMP_KEY, deferred);
  }

  // ---------------------------------------------------------------------------
  // Status bar
  // ---------------------------------------------------------------------------

  private refresh(doc?: vscode.TextDocument) {
    if (!doc || !isSupported(doc.languageId)) {
      this.statusBar.hide();
      return;
    }
    // An inline $schema field takes precedence over any settings-based binding (F10-FR-15).
    const inline = extractInlineSchemaUrl(doc);
    const settingsBinding = findBoundSchemaPath(doc);
    const native = (!inline && !settingsBinding) ? this.detectNativeSchema(doc) : undefined;
    if (inline) {
      // No "Schema: " prefix on a bound state (F04-FR-06): it spent 8 of the
      // 20 visible characters repeating what the icon and tooltip already say.
      this.statusBar.text = `$(file-symlink-file) ${schemaLabel(path.basename(inline))}`;
      this.statusBar.tooltip = settingsBinding
        ? `Inline $schema in this file: ${inline}\n` +
          `Note: a settings binding also exists (${settingsBinding}) but is overridden by the inline value\n` +
          `Click to change or remove`
        : `Inline $schema in this file: ${inline}\nClick to change or remove`;
    } else if (settingsBinding) {
      this.statusBar.text = `$(check) ${schemaLabel(path.basename(settingsBinding))}`;
      this.statusBar.tooltip = `Schema bound: ${settingsBinding}\nClick to change or remove`;
    } else if (native) {
      // No explicit binding — but VS Code resolves a schema natively
      // (F04-FR-15). Reflect that instead of a misleading "unbound".
      // The "(auto)" marker is inside the 20-character budget, not exempt
      // from it — it is part of what the user actually sees.
      const label = schemaLabel(nativeSchemaLabel(native), ' (auto)');
      // Only an extension's jsonValidation is VS Code's own resolution; a
      // catalog match (private catalogs, YAML/TOML files) may be ours alone.
      const how = native.origin === 'catalog'
        ? 'Schema matched automatically by file name (schema catalog)'
        : 'Schema provided automatically by an installed extension';
      this.statusBar.text = `$(check) ${label}`;
      this.statusBar.tooltip =
        `${how}:\n${native.url}\n\n` +
        `JSON Schema Preview's own features (preview, validate, sample data) use this ` +
        `schema automatically — click to set an explicit binding instead.`;
    } else {
      this.statusBar.text = `$(circle-slash) Schema: unbound`;
      this.statusBar.tooltip = 'No JSON Schema bound to this file\nClick to bind one';
    }
    this.statusBar.show();
  }

  /**
   * Find a schema VS Code resolves natively for `doc` (F04-FR-15): an installed
   * extension's `jsonValidation` (in-memory) or a cached catalog entry. Kicks off
   * a one-time background catalog warm so a SchemaStore-only association (e.g. a
   * commitlint config) can light up on a later refresh. Returns undefined on any
   * error so a detection failure never breaks the status bar.
   */
  detectNativeSchema(doc: vscode.TextDocument) {
    try {
      const fileName = vscode.workspace.asRelativePath(doc.uri, false);
      const sources: NativeSchemaSource[] = [
        ...jsonValidationSources(vscode.extensions.all),
        ...(this.catalog?.getCachedEntries ? catalogSources(this.catalog.getCachedEntries()) : []),
      ];
      this.warmCatalogOnce();
      return matchNativeSchema(fileName, sources);
    } catch {
      return undefined;
    }
  }

  /** Populate the catalog cache once per session, then refresh so a newly-cached
   *  match can appear. No-op when the catalog port can't warm. */
  private warmCatalogOnce(): void {
    if (this.catalogWarmStarted || !this.catalog?.warm) { return; }
    this.catalogWarmStarted = true;
    void this.catalog.warm()
      .then(() => this.refresh(vscode.window.activeTextEditor?.document))
      .catch(() => { /* warming is best-effort */ });
  }

  // ---------------------------------------------------------------------------
  // Bind command
  // ---------------------------------------------------------------------------

  /**
   * Bind a schema to `fileUri` (or the active editor's document). With
   * `presetRef` — a catalog suggestion's URL (F12-FR-12) — the source picker is
   * skipped and the flow goes straight to the scope picker, so the user still
   * chooses where (and whether) the binding is written.
   */
  async bindToCurrentFile(fileUri?: vscode.Uri, presetRef?: string) {
    let doc: vscode.TextDocument | undefined;
    if (fileUri) {
      try { doc = await vscode.workspace.openTextDocument(fileUri); } catch { /* fall through */ }
    }
    doc ??= vscode.window.activeTextEditor?.document;

    if (!doc || !isSupported(doc.languageId)) {
      vscode.window.showInformationMessage('Open a JSON, JSONL, YAML or TOML file to bind a schema.');
      return;
    }

    const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
    const docIsYaml = isYaml(doc.languageId);
    const docIsToml = isToml(doc.languageId);
    const current = findBoundSchemaPath(doc);
    const currentInline = extractInlineSchemaUrl(doc);
    // JSONL has no standardised $schema mechanism (F10-FR-02) — every other
    // supported format can carry an inline binding.
    const inlineSupported = doc.languageId !== 'jsonl';

    if (typeof presetRef === 'string' && presetRef.trim()) {
      await this.bindRef(doc, presetRef.trim(), undefined, folder, inlineSupported);
      return;
    }

    type Item = vscode.QuickPickItem & {
      uri?: vscode.Uri; isUrl?: true; isBrowse?: true; isRemove?: true; isCatalog?: true;
    };

    const urlItem: Item = {
      label: '$(globe) Enter URL...',
      description: 'Paste a schema URL (e.g. from SchemaStore)',
      isUrl: true,
    };
    const catalogItem: Item = {
      label: '$(book) Browse catalog...',
      description: 'Search SchemaStore and configured private catalogs',
      isCatalog: true,
    };
    const browseItem: Item = {
      label: '$(folder-opened) Browse file system...',
      description: 'Pick a schema file from anywhere on your computer',
      isBrowse: true,
    };
    const removeItem: Item = {
      label: '$(trash) Remove binding',
      description: currentInline
        ? `currently (inline): ${currentInline}`
        : current ? `currently: ${current}` : 'no binding set',
      isRemove: true,
    };

    const schemaItems = await this.findWorkspaceSchemas();
    const items: Item[] = this.catalog ? [urlItem, catalogItem, browseItem] : [urlItem, browseItem];

    if (schemaItems.length) {
      items.push({ label: 'Workspace schemas', kind: vscode.QuickPickItemKind.Separator } as Item);
      items.push(...schemaItems);
    }

    items.push({ label: '', kind: vscode.QuickPickItemKind.Separator } as Item);
    items.push(removeItem);

    const pick = await vscode.window.showQuickPick(items, {
      placeHolder: `Bind schema to ${vscode.workspace.asRelativePath(doc.uri)}`,
      matchOnDescription: true,
    });
    if (!pick) {return;}

    if (pick.isRemove) {
      // Only offer to remove the inline form when there is actually one to remove
      // (F10-FR-03) — offering a destructive no-op is confusing.
      const target = await this.pickScope(folder !== undefined, {
        forRemove: true,
        allowInline: inlineSupported && currentInline !== undefined,
        tomlInlineOnly: docIsToml,
      });
      if (target === undefined) {return;}
      if (target === INLINE_SCOPE) {
        await this.removeInlineBinding(doc);
        this.refresh(doc);
        return;
      }
      const rmRelFile = relFileForTarget(doc.uri, target);
      await this.removePermBinding(rmRelFile, docIsYaml, folder, target);
      this.refresh(doc);
      return;
    }

    // Resolve the schema reference. URLs are already final; local files are
    // resolved to a path once the target scope is known (F10-FR-05, and see
    // resolveLocalSchemaRef for why Workspace/Global scope need special care).
    let schemaRef: string | undefined;
    let localSchemaUri: vscode.Uri | undefined;

    if (pick.isUrl) {
      const url = await vscode.window.showInputBox({
        title: 'JSON Schema URL',
        placeHolder: 'https://json.schemastore.org/package.json',
        prompt: 'Enter the URL or file path of the JSON Schema',
        validateInput: validateSchemaRefInput,
      });
      if (!url) {return;}
      schemaRef = url.trim();

      // GitHub raw URLs from the "Raw" button embed a short-lived ?token= query
      // parameter. Strip it before storing — it expires quickly, would be exposed
      // in settings files (and potentially committed to the repo), and is redundant
      // once proper OAuth credentials are configured via this extension.
      const stripped = stripEmbeddedUrlToken(schemaRef);
      if (stripped !== schemaRef) {
        schemaRef = stripped;
        vscode.window.showWarningMessage(
          'Embedded GitHub token stripped from URL — it would expire and be exposed in settings. ' +
          'Configure secure authentication so the schema can still be fetched.',
          'Configure Auth',
        ).then(action => {
          if (action === 'Configure Auth') {
            vscode.commands.executeCommand('jsonschema.configureSchemaAuth', schemaRef);
          }
        });
      }
    } else if (pick.isCatalog) {
      // F12: catalog only supplies the URL; scope handling below is unchanged.
      const fileName = vscode.workspace.asRelativePath(doc.uri, false);
      const url = await this.catalog!.browse(fileName);
      if (!url) {return;}
      schemaRef = url.trim();
    } else if (pick.isBrowse) {
      const defaultUri = folder?.uri ?? vscode.Uri.file(path.dirname(doc.uri.fsPath));
      const uris = await vscode.window.showOpenDialog({
        canSelectMany: false,
        canSelectFolders: false,
        filters: { 'JSON Schema': ['json', 'yaml', 'yml'] },
        title: 'Select JSON Schema file',
        openLabel: 'Bind Schema',
        defaultUri,
      });
      if (!uris?.length) {return;}
      localSchemaUri = uris[0];
    } else {
      localSchemaUri = pick.uri!;
    }

    await this.bindRef(doc, schemaRef, localSchemaUri, folder, inlineSupported);
  }

  /** Scope picker + write: the shared tail of every bind path (F04, F12-FR-02). */
  private async bindRef(
    doc: vscode.TextDocument,
    schemaRef: string | undefined,
    localSchemaUri: vscode.Uri | undefined,
    folder: vscode.WorkspaceFolder | undefined,
    inlineSupported: boolean,
  ): Promise<void> {
    const target = await this.pickScope(folder !== undefined, {
      allowInline: inlineSupported,
      tomlInlineOnly: isToml(doc.languageId),
    });
    if (target === undefined) {return;}

    if (target === vscode.ConfigurationTarget.Workspace && !folder) {
      vscode.window.showErrorMessage('File must be inside a workspace folder to use workspace settings.');
      return;
    }

    if (localSchemaUri) {
      schemaRef = this.resolveLocalSchemaRef(localSchemaUri, target, folder);
    }

    if (target === INLINE_SCOPE) {
      await this.writeInlineBinding(doc, schemaRef!);
      this.refresh(doc);
      return;
    }

    const relFile = relFileForTarget(doc.uri, target);
    await this.addPermBinding(relFile, schemaRef!, isYaml(doc.languageId), folder, target);
    this.refresh(doc);
  }

  // ---------------------------------------------------------------------------
  // Local-cache redirection
  // ---------------------------------------------------------------------------

  /**
   * Points the `json.schemas` / `yaml.schemas` binding for `doc` at a locally
   * cached schema copy (`localPath`) instead of the protected remote URL, so the
   * language server reads the local file. Replaces any existing entry for the file.
   */
  async redirectToLocalCache(localPath: string, doc: vscode.TextDocument): Promise<void> {
    const relFile = vscode.workspace.asRelativePath(doc.uri, false);
    const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
    const target = folder
      ? vscode.ConfigurationTarget.Workspace
      : vscode.ConfigurationTarget.Global;
    const scopeUri = target === vscode.ConfigurationTarget.Workspace ? folder?.uri : undefined;
    // Both the VS Code JSON language server and the Red Hat YAML extension require a
    // proper file:// URI for local schema paths — bare absolute paths are not recognised
    // by the YAML extension and are less portable than the URI form.
    const localUri = vscode.Uri.file(localPath).toString();
    await this.writeAddBinding(relFile, localUri, isYaml(doc.languageId), scopeUri, target);
  }

  // ---------------------------------------------------------------------------
  // Local schema-reference resolution
  // ---------------------------------------------------------------------------

  /**
   * Resolves a locally-picked schema file to the string stored as the binding's
   * `url` / `$schema` value.
   *
   * A relative `./...` path is used for WorkspaceFolder and Inline scope, but
   * only when the schema lives in the *same* workspace folder as the document
   * being bound (F04-FR-13 / F10-FR-05): every consumer resolves the relative
   * reference against the *document's* folder — VS Code's language servers for
   * a folder-scoped `json.schemas` entry, and this extension's own validator
   * (`loadSchema` in ValidationManager). A path made relative to a different
   * workspace folder of a multi-root setup would silently resolve inside the
   * wrong project, so cross-folder picks store the absolute path instead.
   *
   * Workspace (.code-workspace) and Global (User) scope always get the
   * absolute path: relative `json.schemas` / `yaml.schemas` URLs are
   * documented as unreliable once the setting lives outside a single folder's
   * own .vscode/settings.json (see e.g. microsoft/vscode#156006, #181187), and
   * User settings have no workspace folder to resolve "./" against at all.
   */
  private resolveLocalSchemaRef(
    uri: vscode.Uri,
    target: BindingTarget,
    docFolder: vscode.WorkspaceFolder | undefined
  ): string {
    const schemaFolder = vscode.workspace.getWorkspaceFolder(uri);
    if (!schemaFolder || schemaFolder.uri.fsPath !== docFolder?.uri.fsPath) {return uri.fsPath;}
    if (target === vscode.ConfigurationTarget.WorkspaceFolder || target === INLINE_SCOPE) {
      return `./${vscode.workspace.asRelativePath(uri, false)}`;
    }
    return uri.fsPath;
  }

  // ---------------------------------------------------------------------------
  // Inline binding (F10)
  // ---------------------------------------------------------------------------

  /** Writes or replaces the file's own `$schema` field (F10-FR-04..F10-FR-09). */
  private async writeInlineBinding(doc: vscode.TextDocument, schemaRef: string): Promise<void> {
    if (!vscode.workspace.isTrusted) {
      vscode.window.showWarningMessage(
        'Inline $schema bindings write to the file itself, which is disabled in untrusted workspaces.'
      );
      return;
    }

    const text = doc.getText();
    let edits: JsoncEdit[];

    if (isYaml(doc.languageId)) {
      const yamlExtensionInstalled = vscode.extensions.getExtension('redhat.vscode-yaml') !== undefined;
      const result = computeYamlSchemaUpsertEdit(text, schemaRef, yamlExtensionInstalled);
      if ('error' in result) { vscode.window.showErrorMessage(result.error); return; }
      edits = [result];
    } else if (isToml(doc.languageId)) {
      const result = computeTomlSchemaUpsertEdit(text, schemaRef);
      if ('error' in result) { vscode.window.showErrorMessage(result.error); return; }
      edits = [result];
    } else {
      const result = computeJsonSchemaInsertEdits(text, schemaRef, this.formattingOptionsFor(doc));
      if ('error' in result) {
        vscode.window.showErrorMessage(result.error);
        return;
      }
      edits = result.edits;
    }

    if (!(await this.applyJsoncEdits(doc, edits))) {return;}

    // F10-FR-05: warn when the embedded reference had to fall back to an
    // absolute, machine-specific path (schema lives outside the data file's
    // workspace folder — including in another folder of a multi-root workspace).
    if (!/^https?:\/\//i.test(schemaRef) && path.isAbsolute(schemaRef)) {
      vscode.window.showInformationMessage(
        `Schema is outside this file's workspace folder, so the absolute path was embedded: ${schemaRef}\n` +
        'This makes the binding machine-specific and reduces portability.'
      );
    }
  }

  /** Removes the file's own `$schema` field, if present (F10-FR-10/11). */
  private async removeInlineBinding(doc: vscode.TextDocument): Promise<void> {
    if (!vscode.workspace.isTrusted) {
      vscode.window.showWarningMessage(
        'Inline $schema bindings write to the file itself, which is disabled in untrusted workspaces.'
      );
      return;
    }

    const text = doc.getText();
    let edits: JsoncEdit[];
    if (isYaml(doc.languageId) || isToml(doc.languageId)) {
      const result = isYaml(doc.languageId) ? computeYamlSchemaRemoveEdit(text) : computeTomlSchemaRemoveEdit(text);
      if (result && 'error' in result) { vscode.window.showErrorMessage(result.error); return; }
      edits = result ? [result] : [];
    } else {
      edits = computeJsonSchemaRemoveEdits(text, this.formattingOptionsFor(doc));
    }

    if (!edits.length) {return;} // nothing to remove
    await this.applyJsoncEdits(doc, edits);
  }

  private formattingOptionsFor(doc: vscode.TextDocument): FormattingOptions {
    const cfg = vscode.workspace.getConfiguration('editor', doc.uri);
    return {
      tabSize: cfg.get<number>('tabSize') ?? 2,
      insertSpaces: cfg.get<boolean>('insertSpaces') ?? true,
      eol: doc.getText().includes('\r\n') ? '\r\n' : '\n',
    };
  }

  /** Applies jsonc-parser-style offset/length edits to `doc` via a vscode.WorkspaceEdit
   *  so the change is undoable and shows as an unsaved edit (F10-NFR-01). */
  private async applyJsoncEdits(doc: vscode.TextDocument, edits: JsoncEdit[]): Promise<boolean> {
    if (!edits.length) {return true;}
    const workspaceEdit = new vscode.WorkspaceEdit();
    for (const e of edits) {
      const start = doc.positionAt(e.offset);
      const end = doc.positionAt(e.offset + e.length);
      workspaceEdit.replace(
        doc.uri,
        new vscode.Range(start.line, start.character, end.line, end.character),
        e.content
      );
    }
    return vscode.workspace.applyEdit(workspaceEdit);
  }

  // ---------------------------------------------------------------------------
  // Scope picker
  // ---------------------------------------------------------------------------

  private async pickScope(
    hasFolder: boolean,
    opts: { forRemove?: boolean; allowInline?: boolean; tomlInlineOnly?: boolean } = {}
  ): Promise<BindingTarget | undefined> {
    const { forRemove = false, allowInline = false, tomlInlineOnly = false } = opts;
    type ScopeItem = vscode.QuickPickItem & { target: BindingTarget };

    // TOML has no settings-based binding mechanism, so the scope is always
    // inline. Still show the picker so the explanatory subtitle appears
    // (F11-FR-12).
    if (tomlInlineOnly) {
      const inlineItem: ScopeItem = {
        label: '$(file-symlink-file) Inline (this file)',
        description: '$schema key',
        target: INLINE_SCOPE,
      };
      const pick = await vscode.window.showQuickPick([inlineItem], {
        placeHolder: 'TOML binding is inline only — the $schema key is written into your file.',
      });
      return pick?.target;
    }

    const items: ScopeItem[] = [];

    if (allowInline) {
      items.push({
        label: '$(file-symlink-file) Inline (this file)',
        description: '$schema field',
        detail: forRemove
          ? 'Remove the $schema field written directly into this file'
          : 'Written directly into this file as a $schema field — portable to other editors and tools',
        target: INLINE_SCOPE,
      });
    }

    if (hasFolder) {
      items.push({
        label: '$(file-directory) Local project',
        description: '.vscode/settings.json',
        detail: 'Saved in this folder\'s .vscode/settings.json — scoped to this project',
        target: vscode.ConfigurationTarget.WorkspaceFolder,
      });

      // Workspace scope only makes sense when a .code-workspace file is active
      const wsFile = vscode.workspace.workspaceFile;
      if (wsFile) {
        items.push({
          label: '$(root-folder) Workspace',
          description: path.basename(wsFile.fsPath),
          detail: `Saved in ${path.basename(wsFile.fsPath)} — applies to all folders in this workspace`,
          target: vscode.ConfigurationTarget.Workspace,
        });
      }
    }

    items.push({
      label: '$(person) User',
      description: '~/.vscode/settings.json',
      detail: 'Saved in your global user settings — applies to all workspaces on this machine',
      target: vscode.ConfigurationTarget.Global,
    });

    if (items.length === 1) {return items[0].target;}

    const pick = await vscode.window.showQuickPick(items, {
      placeHolder: forRemove
        ? 'Remove binding from which settings?'
        : 'Where should this binding be saved?',
    });
    return pick?.target;
  }

  // ---------------------------------------------------------------------------
  // Schema discovery
  // ---------------------------------------------------------------------------

  private async findWorkspaceSchemas() {
    const uris = await vscode.workspace.findFiles(
      '**/*.{json,yaml,yml}',
      '{**/node_modules/**,**/dist/**,**/.git/**}',
      500
    );

    type Item = vscode.QuickPickItem & { uri: vscode.Uri };
    // Read candidates concurrently and off the main thread so a large workspace
    // does not block the extension host (VS Code guidance favours async fs).
    const results = await Promise.all(uris.map(async (uri): Promise<Item | undefined> => {
      try {
        const raw = await fs.promises.readFile(uri.fsPath, 'utf-8');
        if (!isSchemaFileCandidate(uri.fsPath, raw)) {return undefined;}
        return {
          label: `$(file-code) ${path.basename(uri.fsPath)}`,
          description: vscode.workspace.asRelativePath(uri),
          uri,
        };
      } catch {
        return undefined; // unreadable — skip
      }
    }));
    return results.filter((i): i is Item => i !== undefined);
  }

  // ---------------------------------------------------------------------------
  // Persistent binding helpers
  // ---------------------------------------------------------------------------

  private async addPermBinding(
    relFile: string,
    schemaRef: string,
    isYaml: boolean,
    folder: vscode.WorkspaceFolder | undefined,
    target: vscode.ConfigurationTarget
  ) {
    const scopeUri = target !== vscode.ConfigurationTarget.Global ? folder?.uri : undefined;
    await this.writeAddBinding(relFile, schemaRef, isYaml, scopeUri, target);

    // The generate commands need the schema itself: resolve the stored ref
    // (which may be `./relative` to the workspace folder) to an absolute
    // path; URLs pass through unchanged (F16-FR-01, F18-FR-01).
    const schemaAbs = /^https?:\/\//i.test(schemaRef)
      ? schemaRef
      : path.resolve(folder?.uri.fsPath ?? '', schemaRef);
    const action = await vscode.window.showInformationMessage(
      `Schema bound: ${path.basename(schemaRef)} → ${path.basename(relFile)}. Generate sample file?`,
      'Generate Sample',
      'Generate Types',
      'Open Settings'
    );
    if (action === 'Generate Sample') {
      await vscode.commands.executeCommand('jsonschema.generateSampleData', schemaAbs);
    } else if (action === 'Generate Types') {
      await vscode.commands.executeCommand('jsonschema.generateTypes', schemaAbs);
    } else if (action === 'Open Settings') {
      await vscode.commands.executeCommand(
        target === vscode.ConfigurationTarget.Global
          ? 'workbench.action.openSettingsJson'
          : 'workbench.action.openWorkspaceSettingsFile'
      );
    }
  }

  private async removePermBinding(
    relFile: string,
    isYaml: boolean,
    folder: vscode.WorkspaceFolder | undefined,
    target: vscode.ConfigurationTarget
  ) {
    const scopeUri = target !== vscode.ConfigurationTarget.Global ? folder?.uri : undefined;
    await this.writeRemoveBinding(relFile, isYaml, scopeUri, target);

    const action = await vscode.window.showInformationMessage(
      `Schema binding removed from ${path.basename(relFile)}`,
      'Open Settings'
    );
    if (action === 'Open Settings') {
      await vscode.commands.executeCommand(
        target === vscode.ConfigurationTarget.Global
          ? 'workbench.action.openSettingsJson'
          : 'workbench.action.openWorkspaceSettingsFile'
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Low-level settings writers
  // ---------------------------------------------------------------------------

  private async writeAddBinding(
    relFile: string,
    schemaRef: string,
    isYaml: boolean,
    scopeUri: vscode.Uri | undefined,
    target: vscode.ConfigurationTarget
  ) {
    if (isYaml) {
      const cfg = vscode.workspace.getConfiguration('yaml', scopeUri);
      const inspect = cfg.inspect<Record<string, string | string[]>>('schemas');
      const schemas = { ...pickInspectValue(inspect, target) ?? {} };
      for (const key of Object.keys(schemas)) {
        const dropped = dropPattern(schemas[key], relFile);
        if (!dropped) {delete schemas[key];}
        else {schemas[key] = dropped;}
      }
      schemas[schemaRef] = relFile;
      await cfg.update('schemas', schemas, target);
    } else {
      const cfg = vscode.workspace.getConfiguration('json', scopeUri);
      const inspect = cfg.inspect<any[]>('schemas');
      const schemas = (pickInspectValue(inspect, target) ?? []).filter(
        s => !matchesFile(s.fileMatch ?? [], relFile)
      );
      schemas.push({ url: schemaRef, fileMatch: [relFile] });
      await cfg.update('schemas', schemas, target);
    }
  }

  private async writeRemoveBinding(
    relFile: string,
    isYaml: boolean,
    scopeUri: vscode.Uri | undefined,
    target: vscode.ConfigurationTarget
  ) {
    if (isYaml) {
      const cfg = vscode.workspace.getConfiguration('yaml', scopeUri);
      const inspect = cfg.inspect<Record<string, string | string[]>>('schemas');
      const schemas = { ...pickInspectValue(inspect, target) ?? {} };
      for (const key of Object.keys(schemas)) {
        const dropped = dropPattern(schemas[key], relFile);
        if (!dropped) {delete schemas[key];}
        else {schemas[key] = dropped;}
      }
      await cfg.update('schemas', Object.keys(schemas).length ? schemas : undefined, target);
    } else {
      const cfg = vscode.workspace.getConfiguration('json', scopeUri);
      const inspect = cfg.inspect<any[]>('schemas');
      const schemas = (pickInspectValue(inspect, target) ?? []).filter(
        s => !matchesFile(s.fileMatch ?? [], relFile)
      );
      await cfg.update('schemas', schemas.length ? schemas : undefined, target);
    }
  }
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

/** An inline-binding edit, or why it was refused (F10-FR-17). */
export type InlineEditResult = JsoncEdit | { error: string };

const INLINE_SYNTAX_ERROR =
  'Cannot edit the inline $schema binding: fix the syntax errors in this file first.';
const DIRECTIVE_WHITESPACE_ERROR =
  'A yaml-language-server directive ends at the first space, so it cannot hold this path. '
  + 'Remove the inline binding and add it again, or use a path without spaces.';
const TOML_NON_STRING_ERROR =
  'The root "$schema" key is not a string. Fix or remove it, then bind again.';

/** Escapes a value for embedding in a TOML basic string ("..."). TOML basic
 *  strings share JSON's core escape sequences (`\\`, `\"`, `\uXXXX`-escaped
 *  control characters), so this reuses JSON's escaper instead of hand-rolling
 *  a second one — important because an un-escaped Windows path's backslashes
 *  (e.g. `C:\Users\...`) would otherwise be read back as TOML escape
 *  sequences, and an invalid one (`\U` not followed by 8 hex digits) makes
 *  the whole file fail to parse (F11-FR-16). */
function escapeTomlBasicString(value: string): string {
  return JSON.stringify(value).slice(1, -1);
}

/**
 * Returns the schema URL/path bound to this document via any settings scope,
 * or undefined if none. Exported for use by ValidationManager.
 *
 * Resolves the same way VS Code itself does (F04-FR-14): scoped to the
 * document's own resource, so a WorkspaceFolder-scoped entry from a
 * *different* folder is excluded, but checked against every scope that can
 * hold a binding (Global, Workspace, WorkspaceFolder) rather than only
 * whichever `get()` happens to consider "effective" — a workspace can have
 * bindings for different files written at different scopes at once. Matching
 * tries both path forms a binding can be stored in, since which form applies
 * depends on which scope wrote the entry, not on which scope is being read.
 */
export function findBoundSchemaPath(doc: vscode.TextDocument): string | undefined {
  const relFolder = relFileForTarget(doc.uri, vscode.ConfigurationTarget.WorkspaceFolder);
  const relWorkspace = relFileForTarget(doc.uri, vscode.ConfigurationTarget.Workspace);
  const candidates = relFolder === relWorkspace ? [relFolder] : [relFolder, relWorkspace];

  const jsonInspect = vscode.workspace.getConfiguration('json', doc.uri).inspect<any[]>('schemas');
  const jsonSchemas = [
    ...(jsonInspect?.globalValue ?? []),
    ...(jsonInspect?.workspaceValue ?? []),
    ...(jsonInspect?.workspaceFolderValue ?? []),
  ];
  for (const entry of jsonSchemas) {
    const patterns: string[] = entry.fileMatch ?? [];
    if (candidates.some(rel => matchesFile(patterns, rel))) {return entry.url as string;}
  }

  const yamlInspect = vscode.workspace.getConfiguration('yaml', doc.uri)
    .inspect<Record<string, string | string[]>>('schemas');
  const yamlSchemas: Record<string, string | string[]> = {
    ...(yamlInspect?.globalValue ?? {}),
    ...(yamlInspect?.workspaceValue ?? {}),
    ...(yamlInspect?.workspaceFolderValue ?? {}),
  };
  for (const [schemaPath, patterns] of Object.entries(yamlSchemas)) {
    const arr = Array.isArray(patterns) ? patterns : [patterns];
    if (arr.some(p => candidates.some(rel => normalise(p) === normalise(rel)))) {return schemaPath;}
  }

  return undefined;
}

/**
 * Validates a user-entered schema reference for the bind-by-URL flow: it must be
 * a non-empty http(s) URL or a relative (`./`) or absolute file path. Returns an
 * error message for the input box, or undefined when the input is acceptable.
 */
export function validateSchemaRefInput(v: string | undefined): string | undefined {
  if (!v?.trim()) { return 'Required'; }
  if (
    !v.startsWith('http://') &&
    !v.startsWith('https://') &&
    !v.startsWith('./') &&
    !path.isAbsolute(v)
  ) {
    return 'Enter an http/https URL or a relative/absolute file path';
  }
  return undefined;
}

/**
 * Removes an embedded `?token=` query parameter from GitHub raw content URLs.
 * GitHub appends these when you copy the URL from the "Raw" button on a private
 * repo. They are short-lived, expose credentials in plain text, and are redundant
 * once the extension's OAuth auth flow is used instead.
 */
export function stripEmbeddedUrlToken(url: string): string {
  try {
    const u = new URL(url);
    const isGitHub = u.hostname === 'github.com'
      || u.hostname.endsWith('.github.com')
      || u.hostname.endsWith('.githubusercontent.com');
    if (isGitHub && u.searchParams.has('token')) {
      u.searchParams.delete('token');
      return u.toString();
    }
  } catch { /* not a parseable URL — leave as-is */ }
  return url;
}

/**
 * Resolves a local schema reference bound to the data file at `dataUri` to a
 * filesystem path. Validation and navigation share it so they always open the
 * same file (F10-FR-05, F13-FR-12): `file://` URIs become paths, and relative
 * paths resolve from the data file's workspace folder, or from its own
 * directory outside a workspace.
 */
export function resolveLocalSchemaPath(ref: string, dataUri: vscode.Uri): string {
  const fsPath = ref.startsWith('file://') ? vscode.Uri.parse(ref).fsPath : ref;
  if (path.isAbsolute(fsPath)) { return fsPath; }
  const folder = vscode.workspace.getWorkspaceFolder(dataUri);
  return path.join(folder?.uri.fsPath ?? path.dirname(dataUri.fsPath), normalise(fsPath));
}

/** Strip leading ./ so that "./foo.json" and "foo.json" compare equal. */
export function normalise(p: string): string {
  return p.startsWith('./') ? p.slice(2) : p;
}

export function matchesFile(patterns: string[], relFile: string): boolean {
  return patterns.some(p => normalise(p) === normalise(relFile));
}

/** Remove a file pattern from a single-value or array value; returns undefined if empty. */
export function dropPattern(
  patterns: string | string[],
  relFile: string
): string | string[] | undefined {
  const arr = Array.isArray(patterns) ? patterns : [patterns];
  const kept = arr.filter(p => normalise(p) !== normalise(relFile));
  if (!kept.length) {return undefined;}
  return kept.length === 1 ? kept[0] : kept;
}

/**
 * Computes the `fileMatch` path for a document URI given the chosen binding target.
 *
 * - WorkspaceFolder / Global → folder-relative path (no folder-name prefix)
 * - Workspace in a multi-root setup → workspace-root-relative path (includes folder prefix)
 *   so the pattern is unambiguous when stored in the .code-workspace file.
 */
export function relFileForTarget(uri: vscode.Uri, target: vscode.ConfigurationTarget): string {
  if (target === vscode.ConfigurationTarget.Workspace) {
    const isMultiRoot = vscode.workspace.workspaceFile !== undefined
      && (vscode.workspace.workspaceFolders?.length ?? 0) > 1;
    return vscode.workspace.asRelativePath(uri, isMultiRoot);
  }
  return vscode.workspace.asRelativePath(uri, false);
}

/**
 * Reads the right inspect value for a given configuration target so that
 * writeAddBinding / writeRemoveBinding operate on the correct settings layer.
 */
export function pickInspectValue<T>(
  inspect: { workspaceValue?: T; globalValue?: T; workspaceFolderValue?: T } | undefined,
  target: vscode.ConfigurationTarget
): T | undefined {
  if (target === vscode.ConfigurationTarget.WorkspaceFolder) {return inspect?.workspaceFolderValue;}
  if (target === vscode.ConfigurationTarget.Workspace)       {return inspect?.workspaceValue;}
  return inspect?.globalValue;
}

/**
 * Reads the inline `$schema` value from the document's own content —
 * either the JSON `"$schema"` property or a YAML `$schema:` / directive.
 * Returns undefined when the document cannot be parsed or has no schema field.
 * Exported for use by ValidationManager and SchemaAuthStatusBar.
 */
export function extractInlineSchemaUrl(doc: vscode.TextDocument): string | undefined {
  return extractInlineSchemaReference(doc)?.url;
}

const inlineReferenceCache = new WeakMap<vscode.TextDocument, {
  version: number; languageId: string; reference: InlineSchemaReference | undefined;
}>();

/** The active inline binding and its value's source range (F13-FR-11).
 * Shared with extraction so navigation obeys the same precedence and scope.
 * Cached per document version and language (F13-NFR-03); a stand-in document
 * without a version is always re-read. */
export function extractInlineSchemaReference(doc: vscode.TextDocument): InlineSchemaReference | undefined {
  const { version, languageId } = doc;
  const cached = inlineReferenceCache.get(doc);
  if (cached && cached.version === version && cached.languageId === languageId) { return cached.reference; }
  const reference = inlineSchemaReference(doc.getText(), languageId);
  if (typeof version === 'number') { inlineReferenceCache.set(doc, { version, languageId, reference }); }
  return reference;
}

// ---------------------------------------------------------------------------
// Inline binding — pure text-edit computation (F10)
//
// These return jsonc-parser-style {offset, length, content} edits rather than
// mutating anything themselves, so they're plain string→data functions that
// don't need a vscode.TextDocument or any VS Code API to test.
// ---------------------------------------------------------------------------

/** Result of computing the edits to insert/replace an inline JSON `$schema`. */
export type JsonInlineWriteResult = { edits: JsoncEdit[] } | { error: string };

/**
 * Computes the edits needed to insert (as the first key) or replace the
 * JSON/JSONC `"$schema"` property. Returns an `error` instead when the root
 * of the document is not a JSON object (F10-FR-06).
 */
export function computeJsonSchemaInsertEdits(
  text: string,
  schemaRef: string,
  formattingOptions: FormattingOptions
): JsonInlineWriteResult {
  const tree = parseTree(text);
  if (!tree || tree.type !== 'object') {
    return { error: 'The active file must contain a JSON object at the root to add an inline $schema.' };
  }
  const edits = modify(text, ['$schema'], schemaRef, {
    formattingOptions,
    getInsertionIndex: () => 0,
  });
  return { edits };
}

/**
 * Computes the edits needed to remove the JSON/JSONC `"$schema"` property.
 * jsonc-parser's `modify()` also removes the now-dangling comma either side
 * of the property (F10-FR-11). Returns an empty array when there is nothing
 * to remove.
 */
export function computeJsonSchemaRemoveEdits(
  text: string,
  formattingOptions: FormattingOptions
): JsoncEdit[] {
  const tree = parseTree(text);
  if (!tree || tree.type !== 'object') {return [];}
  return modify(text, ['$schema'], undefined, { formattingOptions });
}

/**
 * Computes the single edit needed to write an inline YAML schema reference,
 * following the priority order in F10-FR-09: update an existing directive or
 * plain key in place; otherwise insert a fresh first line, choosing the
 * directive form when the redhat.vscode-yaml extension is installed and a
 * plain `$schema:` key otherwise (or when the path has whitespace, which a
 * directive cannot hold). Returns an error instead of an edit when the YAML
 * has syntax errors: offsets from a partly parsed document could corrupt it
 * or add a duplicate `$schema` line (F10-FR-17).
 */
export function computeYamlSchemaUpsertEdit(
  text: string,
  schemaRef: string,
  yamlExtensionInstalled: boolean
): InlineEditResult {
  if (yamlHasSyntaxErrors(text)) { return { error: INLINE_SYNTAX_ERROR }; }
  const whitespace = /\s/.test(schemaRef);
  const existing = inlineSchemaReference(text, 'yaml', true);
  if (existing) {
    // The directive form is kept (F10-FR-16), but it cannot carry whitespace.
    if (existing.directive && whitespace) { return { error: DIRECTIVE_WHITESPACE_ERROR }; }
    const quoted = !existing.directive && (existing.flow || /^["']/.test(text.slice(existing.start))
      || /[\r\n#]/.test(schemaRef));
    const trailingBreak = /\r?\n$/.exec(text.slice(existing.start, existing.end))?.[0] ?? '';
    return { offset: existing.start, length: existing.end - existing.start,
      content: (quoted ? JSON.stringify(schemaRef) : schemaRef) + trailingBreak };
  }
  const line = yamlExtensionInstalled && !whitespace
    ? `# yaml-language-server: $schema=${schemaRef}\n`
    : `$schema: ${schemaRef}\n`;
  return { offset: 0, length: 0, content: line };
}

/**
 * Computes the edit needed to remove an inline YAML schema reference —
 * either the whole directive-comment line or the whole `$schema:` key line,
 * including its trailing newline. Returns undefined when neither form is
 * present (F10-FR-10), or an error when the YAML has syntax errors (F10-FR-17).
 */
export function computeYamlSchemaRemoveEdit(text: string): InlineEditResult | undefined {
  if (yamlHasSyntaxErrors(text)) { return { error: INLINE_SYNTAX_ERROR }; }
  const existing = inlineSchemaReference(text, 'yaml');
  if (!existing) { return undefined; }
  if (existing.flow) {
    let start = existing.keyStart ?? existing.start;
    let end = existing.end;
    const after = /^(?:\s|#[^\r\n]*\r?\n)*,/.exec(text.slice(end));
    const before = /,(?:\s|#[^\r\n]*(?:\r?\n|$))*$/.exec(text.slice(0, start));
    let content = '';
    if (after) { end += after[0].length; }
    else if (before) {
      start -= before[0].length;
      // Keep comments and whitespace after the previous pair's comma.
      content = before[0].slice(1);
    }
    return { offset: start, length: end - start, content };
  }
  return removeBindingLine(text, existing.keyStart ?? existing.start, existing.end);
}

// ---------------------------------------------------------------------------
// Inline binding — TOML (F11-FR-16/17)
//
// TOML has no built-in schema-binding mechanism, so the inline `"$schema"` key
// is the sole binding form. `$` is not a bare-key character, so the key is
// written in the quoted-key form: `"$schema" = "<ref>"`.
// ---------------------------------------------------------------------------

/**
 * Computes the single edit needed to write an inline TOML schema reference:
 * replace an existing `"$schema" = "<ref>"` value in place, or insert a fresh
 * `"$schema" = "<ref>"` line before the first non-comment, non-blank line so it
 * sits above any `[table]` header (TOML requires top-level keys to precede
 * table sections). (F11-FR-16) Returns an error instead when the TOML does not
 * parse, or its root `"$schema"` is not a string value, rather than risk a
 * duplicate key (F10-FR-17).
 */
export function computeTomlSchemaUpsertEdit(text: string, schemaRef: string): InlineEditResult {
  const parsed = tryParseToml(text);
  if (!parsed) { return { error: INLINE_SYNTAX_ERROR }; }
  const escapedRef = escapeTomlBasicString(schemaRef);
  const existing = inlineSchemaReference(text, 'toml');
  if (existing) {
    return { offset: existing.start, length: existing.end - existing.start,
      content: `"${escapedRef}"` };
  }
  // Not a locatable string, yet the root table has one: inserting would
  // duplicate the key (e.g. `"$schema" = 42` or `"$schema".x = 1`).
  if (parsed.$schema !== undefined) { return { error: TOML_NON_STRING_ERROR }; }

  // Find the first line that is neither blank nor a `#` comment.
  const lines = text.split('\n');
  let offset = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed !== '' && !trimmed.startsWith('#')) { break; }
    offset += line.length + 1; // + newline
  }
  if (offset > text.length) { offset = text.length; }
  return { offset, length: 0, content: `"$schema" = "${escapedRef}"\n` };
}

/**
 * Computes the edit needed to remove an inline TOML schema reference — the whole
 * `"$schema" = "..."` line including its trailing newline. Returns undefined
 * when no such line is present (F11-FR-17), or an error when the TOML does not
 * parse (F10-FR-17).
 */
export function computeTomlSchemaRemoveEdit(text: string): InlineEditResult | undefined {
  if (!tryParseToml(text)) { return { error: INLINE_SYNTAX_ERROR }; }
  const statement = inlineSchemaReference(text, 'toml')?.statement;
  return statement ? { offset: statement.start, length: statement.end - statement.start, content: '' } : undefined;
}

/** Remove the binding statement, including multiline values and a final comment. */
function removeBindingLine(text: string, keyStart: number, valueEnd: number): JsoncEdit {
  const start = text.lastIndexOf('\n', keyStart - 1) + 1;
  const newline = text[valueEnd - 1] === '\n' ? valueEnd - 1 : text.indexOf('\n', valueEnd);
  const end = newline < 0 ? text.length : newline + 1;
  return { offset: start, length: end - start, content: '' };
}
