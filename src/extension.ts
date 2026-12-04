import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { isJsonSchemaFile } from './schemaDocuments';
import {
  openJsonSchema,
  openJsonSchemaFiles,
  previewJsonSchema,
  scheduleLiveUpdate,
  disposeAllPanels,
  scheduleSyncPreviewScroll,
} from './PreviewWebPanel';
import { openConfigFile, configurePreview } from './ConfigWebPanel';
import { openSchemaEditor } from './SchemaEditorPanel';
import { SchemaBindingManager } from './SchemaBindingManager';
import { findBoundSchemaPath, extractInlineSchemaUrl } from './bindingLookup';
import { validateCurrentFile, validationDiagnostics } from './ValidationManager';
import { ValidationFixProvider } from './ValidationFixProvider';
import { CatalogSuggestionProvider } from './CatalogSuggestionProvider';
import { migrateDraftCommand } from './DraftMigrationCommand';
import { SchemaAuthManager, AuthRequiredError } from './SchemaAuthManager';
import { SchemaCache } from './SchemaCache';
import { SchemaAuthCodeActionProvider } from './SchemaAuthCodeActionProvider';
import { SchemaAuthStatusBar } from './SchemaAuthStatusBar';
import { SchemaRefProvider } from './SchemaRefProvider';
import { SchemaRefCompletionProvider } from './SchemaRefCompletionProvider';
import { TomlIntellisenseProvider } from './TomlIntellisenseProvider';
import { SchemaLintManager } from './SchemaLintManager';
import { SchemaCatalogManager } from './SchemaCatalogManager';
import { bundleSchemaCommand } from './SchemaBundleCommand';
import { computeTargetId } from './refTargets';
import { generateTypesCommand } from './GenerateTypesCommand';
import { registerSchemaDiff } from './SchemaDiffCommand';
import { registerWorkspaceValidation } from './WorkspaceValidateCommand';
import { registerSchemaCoverage } from './SchemaCoverageCommand';
import { registerRefGraph } from './RefGraphPanel';
import { isYaml, isSupported, languageForSchemaSource } from './languages';
import { getCacheAutoRefresh, getValidateOnSave } from './settings';
import { registerSchemaOutline } from './SchemaOutlineProvider';
import { registerSchemaRefactorings } from './SchemaRefactorProvider';
import { registerSchemaTests } from './SchemaTestsCommand';
import { registerCompatCodeLens } from './CompatCodeLensProvider';
import { registerLanguageModelTools } from './LanguageModelTools';
import { aiCommands } from './ai/commands';
import { registerMcpServerDefinition } from './McpServerDefinition';
import { enrichInferredSchema } from './inferenceEnrich';
import { META_SCHEMA } from './draftMigration';
import { confirm } from './notify';
import { createSchema } from 'genson-js';

export function activate(context: vscode.ExtensionContext) {
  const output = vscode.window.createOutputChannel('JSON Schema Preview', { log: true });
  context.subscriptions.push(output);
  output.info('Extension "json-schema-preview" is now active');

  // ── Auth infrastructure (created first; other components depend on these) ──
  const authManager = new SchemaAuthManager(context);
  const schemaCache = new SchemaCache(context, authManager);

  // ── Validation quick-fix provider (F21) — records fixes from each validation
  //    run and surfaces them as code actions on the validation diagnostics. ──
  const validationFixProvider = new ValidationFixProvider();

  function setJsonSchemaPreviewContext(document: vscode.TextDocument) {
    const isJsonSchema = isJsonSchemaFile(document);
    vscode.commands.executeCommand('setContext', 'jsonschema.isJsonSchema', isJsonSchema);
  }

  function maybeAutoPreview(doc: vscode.TextDocument) {
    const cfg = vscode.workspace.getConfiguration('jsonschema.preview');
    if (!cfg.get<boolean>('autoOpen')) { return; }
    if (!isJsonSchemaFile(doc)) { return; }
    if (doc.uri.scheme === 'untitled') { return; }
    void openJsonSchema(context, doc.uri, /* silent */ true);
  }

  // ── Automatic schema-cache revalidation (F08-FR-14/17) ─────────────────────
  // `onOpen` revalidates at most once per schema per session; `daily` relies on
  // the cache's own 24 h throttle. Failures are swallowed inside revalidate().
  const revalidatedThisSession = new Set<string>();
  function maybeRevalidateCache(doc: vscode.TextDocument): void {
    const mode = getCacheAutoRefresh();
    if (mode === 'off') { return; }
    if (doc.uri.scheme === 'untitled') { return; }
    if (!isSupported(doc.languageId)) { return; }

    const ref = findBoundSchemaPath(doc) ?? extractInlineSchemaUrl(doc);
    if (!ref) { return; }
    const url = SchemaAuthManager.isRemoteUrl(ref) ? ref : schemaCache.getOriginalUrl(ref);
    if (!url || !schemaCache.isCached(url)) { return; }

    if (mode === 'onOpen') {
      if (revalidatedThisSession.has(url)) { return; }
      revalidatedThisSession.add(url);
    }
    void schemaCache.revalidate(url, mode);
  }

  if (vscode.window.activeTextEditor?.document) {
    const doc = vscode.window.activeTextEditor.document;
    setJsonSchemaPreviewContext(doc);
    maybeAutoPreview(doc);
    maybeRevalidateCache(doc);
  }

  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(e => {
      if (e?.document) {
        setJsonSchemaPreviewContext(e.document);
        maybeAutoPreview(e.document);
        maybeRevalidateCache(e.document);
      }
    }),

    vscode.workspace.onDidOpenTextDocument(doc => {
      maybeAutoPreview(doc);
    }),

    vscode.workspace.onDidSaveTextDocument(document => {
      if (openJsonSchemaFiles[document.uri.fsPath]) {
        void openJsonSchema(context, document.uri, true);
      }
      if (vscode.window.activeTextEditor?.document) {
        setJsonSchemaPreviewContext(vscode.window.activeTextEditor.document);
      }
      void maybeValidateOnSave(document);
    }),

    vscode.workspace.onDidChangeTextDocument(e => {
      // Setting first: isJsonSchemaFile may parse the document, on every keystroke.
      if (!vscode.workspace.getConfiguration('jsonschema.preview').get<boolean>('liveUpdate')) { return; }
      const doc = e.document;
      if (!isJsonSchemaFile(doc)) { return; }
      scheduleLiveUpdate(context, doc);
    }),

    // F28-FR-02 — editor scroll drives the preview panel's scroll position.
    vscode.window.onDidChangeTextEditorVisibleRanges(e => {
      scheduleSyncPreviewScroll(e.textEditor.document, e.visibleRanges[0]?.start.line ?? 0);
    }),

    // F28-FR-08 — clicking a line (or a Ctrl+F jump) without necessarily
    // scrolling also nudges the preview to the matching section.
    vscode.window.onDidChangeTextEditorSelection(e => {
      const pos = e.selections[0]?.active;
      scheduleSyncPreviewScroll(e.textEditor.document, pos?.line ?? 0, pos?.character ?? 0);
    }),

    validationDiagnostics,
  );

  // ── Binding manager & auth status bar ─────────────────────────────────────
  const catalogManager = new SchemaCatalogManager(context, authManager);
  const bindingManager = new SchemaBindingManager(context, catalogManager);
  // Clean up temp bindings left by previous extension versions — started here,
  // not in the constructor, so constructing the manager stays synchronous.
  void bindingManager.cleanupTemporaryBindings();
  SchemaAuthStatusBar.register(authManager, context);

  // ── Code action provider (Options 1: lightbulb on $schema lines) ──────────
  context.subscriptions.push(
    vscode.languages.registerCodeActionsProvider(
      [
        { language: 'json' },
        { language: 'jsonc' },
        { language: 'yaml' },
        { language: 'yml' },
      ],
      new SchemaAuthCodeActionProvider(authManager, schemaCache),
      { providedCodeActionKinds: SchemaAuthCodeActionProvider.providedCodeActionKinds },
    ),
    // ── Validation quick fixes (F21): lightbulb on validation diagnostics ──────
    vscode.languages.registerCodeActionsProvider(
      // Every format validation supports (F21-FR-10..12), under each id the
      // installed YAML/TOML/JSONL extensions may register for it.
      [
        { language: 'json' }, { language: 'jsonc' }, { language: 'jsonl' },
        { language: 'yaml' }, { language: 'yml' }, { language: 'toml' },
      ],
      validationFixProvider,
      { providedCodeActionKinds: ValidationFixProvider.providedCodeActionKinds },
    ),
    // ── Catalog suggestion (F12-FR-12/13): bind a fileMatch-matched schema ─────
    vscode.languages.registerCodeActionsProvider(
      [
        { language: 'json' }, { language: 'jsonc' }, { language: 'jsonl' },
        { language: 'yaml' }, { language: 'yml' }, { language: 'toml' },
      ],
      new CatalogSuggestionProvider(catalogManager),
      { providedCodeActionKinds: CatalogSuggestionProvider.providedCodeActionKinds },
    ),
    // Fixes are computed for a specific text version; drop them once the text
    // moves on or the document closes (F21-FR-09).
    vscode.workspace.onDidChangeTextDocument(e => validationFixProvider.clear(e.document.uri)),
    vscode.workspace.onDidCloseTextDocument(d => validationFixProvider.clear(d.uri)),
  );

  // ── $ref navigation & hover (F13) ─────────────────────────────────────────
  context.subscriptions.push(...SchemaRefProvider.register(schemaCache));
  // F13-FR-14..16 — `$ref` completion while typing a reference.
  context.subscriptions.push(SchemaRefCompletionProvider.register());

  // ── TOML schema IntelliSense (F19) ─────────────────────────────────────────
  context.subscriptions.push(...TomlIntellisenseProvider.register(schemaCache));

  // ── Schema linting (F17) ───────────────────────────────────────────────────
  new SchemaLintManager().register(context);

  // ── Schema diff (F15) ──────────────────────────────────────────────────────
  registerSchemaDiff(context, authManager);

  // ── Workspace validation report (F20) ──────────────────────────────────────
  registerWorkspaceValidation(context, authManager, schemaCache);

  // ── Schema coverage / unused-in-data lens (F23) ─────────────────────────────
  registerSchemaCoverage(context, schemaCache);

  // ── $ref dependency graph view (F24) ────────────────────────────────────────
  registerRefGraph(context, authManager, schemaCache);

  // ── Schema-aware outline & breadcrumbs (F31) ────────────────────────────────
  registerSchemaOutline(context);

  // ── Schema refactorings: extract/inline/rename/find-refs/unused (F30) ───────
  registerSchemaRefactorings(context);

  // ── Declarative schema test suites (F29) ────────────────────────────────────
  registerSchemaTests(context);

  // ── Passive backward-compatibility lens (F26-FR-07) ─────────────────────────
  registerCompatCodeLens(context);

  // ── Agent tools: the deterministic engines, callable by a model (F33) ───────
  registerLanguageModelTools(context);
  // F33-FR-15 — in a capable host, agent mode discovers `jstk mcp` on install.
  registerMcpServerDefinition(context);

  // ── Commands ───────────────────────────────────────────────────────────────
  context.subscriptions.push(
    // ── AI-assisted authoring (F32). Every command refuses before any model
    //    request while `jsonschema.ai.enabled` is false (S20-SR-01). ─────────
    ...aiCommands().map(([id, handler]) => vscode.commands.registerCommand(id, handler)),

    vscode.commands.registerCommand('jsonschema.preview',  previewJsonSchema(context)),

    vscode.commands.registerCommand('jsonschema.edit', (uri: vscode.Uri) => {
      const target = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (target) { void openSchemaEditor(context, target); }
    }),

    vscode.commands.registerCommand('jsonschema.configure',          () => configurePreview()),
    vscode.commands.registerCommand('jsonschema.openConfig',         () => openConfigFile()),
    vscode.commands.registerCommand('jsonschema.bindToCurrentFile',  (uri?: vscode.Uri, presetRef?: string) => bindingManager.bindToCurrentFile(uri, presetRef)),
    vscode.commands.registerCommand('jsonschema.validateFile',       validateCurrentFile(authManager, schemaCache, validationFixProvider, doc => bindingManager.detectNativeSchema(doc))),

    // ── Migrate a schema between drafts (F22) ─────────────────────────────────
    vscode.commands.registerCommand('jsonschema.migrateDraft', migrateDraftCommand()),

    // ── Option 2: configure auth (entry point from status bar, code action, errors) ──
    vscode.commands.registerCommand('jsonschema.configureSchemaAuth', async (url?: string) => {
      if (!url) {
        const doc = vscode.window.activeTextEditor?.document;
        url = doc
          ? (findBoundSchemaPath(doc) ?? extractInlineSchemaUrl(doc) ?? undefined)
          : undefined;
      }
      if (!url || !SchemaAuthManager.isRemoteUrl(url)) {
        vscode.window.showInformationMessage('No remote schema URL found for the current file.');
        return;
      }
      const configured = await authManager.configureAuth(url);
      if (configured) {
        const host = SchemaAuthManager.hostOf(url);
        const action = await vscode.window.showInformationMessage(
          `Authentication configured for ${host}. Cache the schema locally to fix IntelliSense warnings?`,
          'Cache Schema',
          'Not Now',
        );
        if (action === 'Cache Schema') {
          await vscode.commands.executeCommand('jsonschema.cacheSchemaLocally', url);
        }
      }
    }),

    // ── Option 4: download schema locally and redirect json.schemas / yaml.schemas ──
    vscode.commands.registerCommand('jsonschema.cacheSchemaLocally', async (url?: string, docUri?: vscode.Uri) => {
      if (!url) {
        const doc = vscode.window.activeTextEditor?.document;
        url = doc ? (findBoundSchemaPath(doc) ?? extractInlineSchemaUrl(doc) ?? undefined) : undefined;
        docUri ??= doc?.uri;
      }
      if (!url) {
        vscode.window.showInformationMessage('No schema URL found for the current file.');
        return;
      }
      if (!SchemaAuthManager.isRemoteUrl(url)) {
        const original = schemaCache.getOriginalUrl(url);
        vscode.window.showInformationMessage(
          original
            ? 'Schema is already cached locally. Run "JSON Schema: Refresh Schema Cache" to re-download.'
            : 'No remote schema URL found for the current file.',
        );
        return;
      }

      const doc = docUri
        ? await vscode.workspace.openTextDocument(docUri)
        : vscode.window.activeTextEditor?.document;
      if (!doc) { return; }

      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Caching schema from ${SchemaAuthManager.hostOf(url)}…`,
        },
        async () => {
          try {
            const localPath = await schemaCache.download(url!);
            await bindingManager.redirectToLocalCache(localPath, doc);
            vscode.window.showInformationMessage(
              `Schema cached. Language server will now use the local copy for ${path.basename(doc.uri.fsPath)}.`,
            );
          } catch (e) {
            if (e instanceof AuthRequiredError) {
              const action = await vscode.window.showErrorMessage(
                `Schema at ${SchemaAuthManager.hostOf(e.url)} requires authentication. Configure it first.`,
                'Configure Auth',
              );
              if (action === 'Configure Auth') {
                vscode.commands.executeCommand('jsonschema.configureSchemaAuth', e.url);
              }
            } else {
              vscode.window.showErrorMessage(`Failed to cache schema: ${(e as Error).message}`);
            }
          }
        },
      );
    }),

    // ── Re-download a previously cached schema ────────────────────────────────
    vscode.commands.registerCommand('jsonschema.refreshSchemaCache', async (url?: string) => {
      if (!url) {
        const doc = vscode.window.activeTextEditor?.document;
        url = doc ? (schemaCache.getOriginalUrl(findBoundSchemaPath(doc) ?? '') ?? undefined) : undefined;
      }
      if (!url) {
        vscode.window.showInformationMessage('No cached schema found for the current file.');
        return;
      }
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Refreshing schema cache…' },
        async () => {
          try {
            await schemaCache.download(url!);
            confirm('Schema cache refreshed.');
          } catch (e) {
            vscode.window.showErrorMessage(`Failed to refresh cache: ${(e as Error).message}`);
          }
        },
      );
    }),

    vscode.commands.registerCommand('jsonschema.bundleSchema', bundleSchemaCommand(authManager, schemaCache)),

    // ── Generate TypeScript types from a schema (F18) ─────────────────────────
    vscode.commands.registerCommand('jsonschema.generateTypes', generateTypesCommand(authManager, schemaCache)),

    vscode.commands.registerCommand('jsonschema.inferSchema', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        vscode.window.showInformationMessage('Open a JSON, JSONL, YAML or TOML file to generate a schema from it.');
        return;
      }

      const doc = editor.document;
      let data: unknown;
      try {
        const { stripJsoncComments, parseJsonl, isToml, parseToml } = await import('./languages');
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
    }),

    // ── Generate a valid sample instance from a schema (F16) ─────────────────
    // The optional `schemaSource` (absolute path or URL) serves the Bind
    // Schema… success-notification entry point (F16-FR-01), where the active
    // editor is the data file rather than the schema. Remote sources are read
    // from the local cache only (F16-NFR-01: no network beyond cached refs).
    vscode.commands.registerCommand('jsonschema.generateSampleData', async (schemaSource?: string) => {
      const { parseSchemaText, parseRef, refKind, parseJsonPointer, resolvePointer } =
        await import('./schemaPointer');
      const { generateAndValidate } = await import('./sampleDataGenerator');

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
      if (count > 1) {
        const { generateMany, renderJsonl } = await import('./sampleDataGenerator');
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
    }),
  );

/**
   * F03-FR-17 — re-validate a bound data file on save when the setting asks for
   * it. Silent by design (diagnostics only, no notification) and cache-only for
   * remote schemas, so saving never blocks on the network. This is the gap the
   * editor's own language servers leave open for YAML, TOML, JSONL and
   * authenticated schemas.
   */
  async function maybeValidateOnSave(document: vscode.TextDocument): Promise<void> {
    const mode = getValidateOnSave();
    if (mode === 'off') { return; }
    if (isJsonSchemaFile(document) || !isSupported(document.languageId)) { return; }

    const explicit = extractInlineSchemaUrl(document) ?? findBoundSchemaPath(document);
    if (!explicit && mode !== 'always') { return; }
    if (!explicit && !bindingManager.detectNativeSchema(document)) { return; }

    try {
      await validateCurrentFile(
        authManager,
        schemaCache,
        validationFixProvider,
        doc => bindingManager.detectNativeSchema(doc),
        { silent: true, document },
      )();
    } catch {
      // A save must never surface an error the user did not ask for.
    }
  }
}

export function deactivate() {
  disposeAllPanels();
}
