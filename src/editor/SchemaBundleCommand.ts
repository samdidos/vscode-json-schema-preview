// F14 — the bundle/dereference command. Thin VS Code glue over the pure
// schemaBundler: mode picker, an auth/cache-backed async resolver, cancellable
// progress, and an untitled-editor result. The source file is never modified.
// F14-FR-13 — or a bundle written to a file and kept in sync (BundleSyncs).
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { confirm } from './notify';
import { bundleSchema, dereferenceSchema } from '../core/schemaBundler';
import { parseSchemaText } from '../core/schemaPointer';
import { isJsonSchemaFile } from './schemaDocuments';
import { isYaml } from '../core/languages';
import { SchemaAuthManager, AuthRequiredError } from './SchemaAuthManager';
import { SchemaCache } from './SchemaCache';
import { makeResolver, trackProgress } from './schemaResolver';
import { localDependencies, createDebouncer, WATCH_DEBOUNCE_MS, type Timers, type Debouncer } from '../core/watchDeps';
import { readSchemaFromDisk } from './watchModes';

type Mode = 'bundle' | 'dereference' | 'sync';

export const STOP_BUNDLE_SYNC_COMMAND = 'jsonschema.stopBundleSync';

/** Serialize a bundle in the root's own format (JSON or YAML). */
async function serializeBundle(schema: unknown, languageId: string): Promise<string> {
  return isYaml(languageId)
    ? (await import('yaml')).stringify(schema)
    : JSON.stringify(schema, null, 2) + '\n';
}

/** One bundle kept in sync with its sources. */
interface BundleSync {
  root: string;
  target: string;
  languageId: string;
  /** Local files the root depends on, itself included; refreshed on each rebuild. */
  deps: Set<string>;
}

/**
 * F14-FR-13 — the bundles being kept in sync. Each is rebuilt, debounced, when
 * its root or a document it references is saved, and written over its target
 * file. A status bar item shows how many are live and stops them; disposing
 * the registry (the window closing) stops them all.
 */
export class BundleSyncs implements vscode.Disposable {
  private readonly syncs = new Map<string, BundleSync>();
  private readonly status: vscode.StatusBarItem;
  private readonly debouncer: Debouncer<string>;
  private readonly listener: vscode.Disposable;
  /** The rebuild running for each target, and the targets saved again meanwhile. */
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly again = new Set<string>();

  constructor(
    private readonly auth: SchemaAuthManager,
    private readonly cache: SchemaCache,
    timers?: Timers,
  ) {
    this.status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left);
    this.status.command = STOP_BUNDLE_SYNC_COMMAND;
    this.debouncer = createDebouncer<string>(target => { void this.rebuild(target); }, WATCH_DEBOUNCE_MS, timers);
    this.listener = vscode.workspace.onDidSaveTextDocument(doc => this.saved(doc.uri.fsPath));
  }

  /** Targets currently kept in sync. */
  get targets(): string[] {
    return [...this.syncs.keys()];
  }

  /** Start keeping `target` in sync with the bundle of `root`. */
  async start(root: string, target: string, languageId: string): Promise<void> {
    this.syncs.set(target, { root, target, languageId, deps: await localDependencies(root, readSchemaFromDisk) });
    this.refreshStatus();
  }

  /** A file was saved: queue a rebuild of every bundle that depends on it. */
  saved(file: string): void {
    for (const sync of this.syncs.values()) {
      if (file !== sync.target && sync.deps.has(file)) { this.debouncer.push(sync.target, file); }
    }
  }

  /**
   * Rebuild one bundle from disk and write it; a failure warns and keeps the
   * sync. One rebuild per target runs at a time: a save during a rebuild queues
   * one more, so a slow (remote) rebuild can never land after a newer one.
   */
  rebuild(target: string): Promise<void> {
    const running = this.inFlight.get(target);
    if (running) { this.again.add(target); return running; }
    const run = (async () => {
      do {
        this.again.delete(target);
        await this.rebuildOnce(target);
      } while (this.again.has(target));
    })().finally(() => this.inFlight.delete(target));
    this.inFlight.set(target, run);
    return run;
  }

  private async rebuildOnce(target: string): Promise<void> {
    const sync = this.syncs.get(target);
    if (!sync) { return; }
    try {
      const root = await readSchemaFromDisk(sync.root);
      const { schema } = await bundleSchema(root, makeResolver(this.auth, this.cache, sync.root), { rootId: sync.root });
      // Stopped while it was building: the target is no longer ours to write.
      if (this.syncs.get(target) !== sync) { return; }
      await fs.promises.writeFile(target, await serializeBundle(schema, sync.languageId), 'utf-8');
      sync.deps = await localDependencies(sync.root, readSchemaFromDisk);
    } catch (e) {
      vscode.window.showWarningMessage(`Bundle sync for ${path.basename(target)} failed: ${(e as Error).message}`);
    }
  }

  /** Stop one bundle (or, unasked, the only one); with several, ask which. */
  async stop(target?: string): Promise<void> {
    let chosen = target;
    if (!chosen) {
      const targets = this.targets;
      if (!targets.length) {
        vscode.window.showInformationMessage('No bundle is being kept in sync.');
        return;
      }
      chosen = targets.length === 1
        ? targets[0]
        : (await vscode.window.showQuickPick(
          [{ label: 'All', target: '' }, ...targets.map(t => ({ label: path.basename(t), description: t, target: t }))],
          { title: 'Stop keeping a bundle in sync' },
        ))?.target;
      if (chosen === undefined) { return; }
    }
    if (chosen === '') { this.syncs.clear(); } else { this.syncs.delete(chosen); }
    this.refreshStatus();
  }

  private refreshStatus(): void {
    const count = this.syncs.size;
    if (!count) { this.status.hide(); return; }
    const only = count === 1 ? path.basename(this.targets[0]) : `${count} bundles`;
    this.status.text = `$(sync) Bundle sync: ${only}`;
    this.status.tooltip = 'Bundles kept in sync with their schemas — click to stop';
    this.status.show();
  }

  dispose(): void {
    this.syncs.clear();
    this.debouncer.dispose();
    this.listener.dispose();
    this.status.dispose();
  }
}

/** Create the sync registry and its stop command, disposed with the extension. */
export function registerBundleSync(
  context: vscode.ExtensionContext,
  auth: SchemaAuthManager,
  cache: SchemaCache,
): BundleSyncs {
  const syncs = new BundleSyncs(auth, cache);
  context.subscriptions.push(
    syncs,
    vscode.commands.registerCommand(STOP_BUNDLE_SYNC_COMMAND, () => syncs.stop()),
  );
  return syncs;
}

export function bundleSchemaCommand(auth: SchemaAuthManager, cache: SchemaCache, syncs?: BundleSyncs) {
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

    const modes: Array<{ label: string; detail: string; id: Mode }> = [
      { label: 'Bundle (refs → $defs)', detail: 'Pull external schemas into $defs and rewrite refs — round-trippable', id: 'bundle' },
      { label: 'Dereference (inline)', detail: 'Replace refs with their target inline — maximally portable; cycles kept as $defs refs', id: 'dereference' },
    ];
    // F14-FR-13 — a saved schema can have its bundle kept in sync on disk.
    if (syncs && doc.uri.scheme === 'file') {
      modes.push({ label: 'Bundle to a file, kept in sync…', detail: 'Write the bundle to a file and rebuild it whenever the schema or a file it references is saved', id: 'sync' });
    }
    const modePick = await vscode.window.showQuickPick(
      modes,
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
          result = mode !== 'dereference'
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
    if (mode === 'sync' && syncs) {
      const ext = path.extname(doc.uri.fsPath);
      const target = await vscode.window.showSaveDialog({
        title: 'Save the bundle (kept in sync)',
        defaultUri: vscode.Uri.file(doc.uri.fsPath.slice(0, doc.uri.fsPath.length - ext.length) + `.bundled${ext || '.json'}`),
        filters: language === 'yaml' ? { YAML: ['yaml', 'yml'] } : { JSON: ['json'] },
      });
      if (!target) { return; }
      if (target.fsPath === doc.uri.fsPath) {
        vscode.window.showErrorMessage('The bundle cannot overwrite the schema it is built from.');
        return;
      }
      await fs.promises.writeFile(target.fsPath, await serializeBundle(result.schema, doc.languageId), 'utf-8');
      await syncs.start(doc.uri.fsPath, target.fsPath, doc.languageId);
      confirm(`Bundle written to ${path.basename(target.fsPath)} — kept in sync until you stop it.`);
      return;
    }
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
