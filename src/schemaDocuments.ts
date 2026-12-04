// F01-FR-02 / F34-FR-13 — "is this editor document a JSON Schema?", asked by
// the toolbar context key and by most schema providers. The decision itself is
// the pure `isSchemaText`; this adapts an editor document to it.
import type * as vscode from 'vscode';
import { getSchemaDetection } from './settings';
import { isSchemaText } from './schemaDetection';

export function isJsonSchemaFile(document?: vscode.TextDocument): boolean {
  if (!document) { return false; }
  return isSchemaText(document.getText(), document.languageId, document.uri?.path ?? '', getSchemaDetection());
}
