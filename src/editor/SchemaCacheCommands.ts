// F07 / F08 — the commands that configure credentials for a remote schema,
// download it into the local cache and redirect its binding there, and
// re-download a cached copy. Entry points: the status bar, the auth code
// action, and the error notifications of every feature that fetches.
import * as vscode from 'vscode';
import * as path from 'path';
import { findBoundSchemaPath, extractInlineSchemaUrl } from './bindingLookup';
import { SchemaAuthManager, AuthRequiredError } from './SchemaAuthManager';
import { confirm } from './notify';
import type { ExtensionServices } from './extensionServices';

export function schemaCacheCommands(services: Pick<ExtensionServices, 'auth' | 'cache' | 'bindings'>): vscode.Disposable[] {
  const { auth: authManager, cache: schemaCache, bindings: bindingManager } = services;
  return [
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
  ];
}
