// F03-FR-17 — validate a bound data file when it is saved, if the setting asks.
import type * as vscode from 'vscode';
import { isJsonSchemaFile } from './schemaDocuments';
import { isSupported } from '../core/languages';
import { getValidateOnSave } from './settings';
import { findBoundSchemaPath, extractInlineSchemaUrl } from './bindingLookup';
import { validateCurrentFile } from './ValidationManager';
import type { ExtensionServices } from './extensionServices';

/**
 * F03-FR-17 — re-validate a bound data file on save when the setting asks for
 * it. Silent by design (diagnostics only, no notification) and cache-only for
 * remote schemas, so saving never blocks on the network. This is the gap the
 * editor's own language servers leave open for YAML, TOML, JSONL and
 * authenticated schemas.
 */
export function validateOnSave(services: Pick<ExtensionServices, 'auth' | 'cache' | 'bindings' | 'fixes'>) {
  const { auth: authManager, cache: schemaCache, bindings: bindingManager, fixes: validationFixProvider } = services;
  return async (document: vscode.TextDocument): Promise<void> => {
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
  };
}
