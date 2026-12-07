import * as vscode from 'vscode';
import { isJsonSchemaFile } from './editor/schemaDocuments';
import { useCacheForDialects } from './editor/dialectSources';
import {
  openJsonSchema,
  openJsonSchemaFiles,
  previewJsonSchema,
  scheduleLiveUpdate,
  disposeAllPanels,
  scheduleSyncPreviewScroll,
} from './editor/PreviewWebPanel';
import { openConfigFile, configurePreview } from './editor/ConfigWebPanel';
import { openSchemaEditor } from './editor/SchemaEditorPanel';
import { SchemaBindingManager } from './editor/SchemaBindingManager';
import { findBoundSchemaPath, extractInlineSchemaUrl } from './editor/bindingLookup';
import { validateCurrentFile, validationDiagnostics } from './editor/ValidationManager';
import { ValidationFixProvider } from './editor/ValidationFixProvider';
import { CatalogSuggestionProvider } from './editor/CatalogSuggestionProvider';
import { migrateDraftCommand } from './editor/DraftMigrationCommand';
import { SchemaAuthManager } from './editor/SchemaAuthManager';
import { SchemaCache } from './editor/SchemaCache';
import { SchemaAuthCodeActionProvider } from './editor/SchemaAuthCodeActionProvider';
import { SchemaAuthStatusBar } from './editor/SchemaAuthStatusBar';
import { SchemaRefProvider } from './editor/SchemaRefProvider';
import { SchemaRefCompletionProvider } from './editor/SchemaRefCompletionProvider';
import { TomlIntellisenseProvider } from './editor/TomlIntellisenseProvider';
import { SchemaLintManager } from './editor/SchemaLintManager';
import { SchemaCatalogManager } from './editor/SchemaCatalogManager';
import { bundleSchemaCommand, registerBundleSync } from './editor/SchemaBundleCommand';
import { generateTypesCommand } from './editor/GenerateTypesCommand';
import { registerSchemaDiff } from './editor/SchemaDiffCommand';
import { registerWorkspaceValidation } from './editor/WorkspaceValidateCommand';
import { registerSchemaCoverage } from './editor/SchemaCoverageCommand';
import { registerRefGraph } from './editor/RefGraphPanel';
import { isSupported } from './core/languages';
import { getCacheAutoRefresh } from './editor/settings';
import { registerSchemaOutline } from './editor/SchemaOutlineProvider';
import { registerSchemaRefactorings } from './editor/SchemaRefactorProvider';
import { registerSchemaTests } from './editor/SchemaTestsCommand';
import { registerCompatCodeLens } from './editor/CompatCodeLensProvider';
import { registerLanguageModelTools } from './editor/LanguageModelTools';
import { aiCommands } from './editor/ai/commands';
import { registerMcpServerDefinition } from './editor/McpServerDefinition';
import { schemaCacheCommands } from './editor/SchemaCacheCommands';
import { registerInferSchema } from './editor/InferSchemaCommand';
import { registerGenerateSampleData } from './editor/SampleDataCommand';
import { validateOnSave } from './editor/validateOnSave';
import type { ExtensionServices } from './editor/extensionServices';

export function activate(context: vscode.ExtensionContext) {
  const output = vscode.window.createOutputChannel('JSON Schema Preview', { log: true });
  context.subscriptions.push(output);
  output.info('Extension "json-schema-preview" is now active');

  // ── Auth infrastructure (created first; other components depend on these) ──
  const authManager = new SchemaAuthManager(context);
  const schemaCache = new SchemaCache(context, authManager);
  // F34-FR-14 / F17-FR-22 — cached custom meta-schemas serve detection and lint.
  useCacheForDialects(schemaCache);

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
  const services: ExtensionServices = {
    context, auth: authManager, cache: schemaCache, catalog: catalogManager,
    bindings: bindingManager, fixes: validationFixProvider,
  };
  // F03-FR-17 — silent, cache-only validation of a bound file on save.
  const maybeValidateOnSave = validateOnSave(services);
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
  registerSchemaDiff(context, authManager, schemaCache);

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
  registerCompatCodeLens(context, schemaCache);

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

    // ── Credentials and the local schema cache (F07/F08) ───────────────────────
    ...schemaCacheCommands(services),

    vscode.commands.registerCommand('jsonschema.bundleSchema', bundleSchemaCommand(authManager, schemaCache, registerBundleSync(context, authManager, schemaCache))),

    // ── Generate TypeScript types from a schema (F18) ─────────────────────────
    vscode.commands.registerCommand('jsonschema.generateTypes', generateTypesCommand(authManager, schemaCache)),

    // ── Infer a schema from data (F06) and sample data from a schema (F16) ────
    registerInferSchema(),
    registerGenerateSampleData(schemaCache),

  );

}

export function deactivate() {
  disposeAllPanels();
}
