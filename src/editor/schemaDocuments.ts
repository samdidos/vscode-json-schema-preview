// F01-FR-02 / F34-FR-13 — "is this editor document a JSON Schema?", asked by
// the toolbar context key on every keystroke and by most schema providers.
// The decision itself is the pure `isSchemaText`; this adapter remembers it
// per document version (and detection level), so a document is parsed once
// per edit rather than once per asking feature (S03-SR-19).
import type * as vscode from 'vscode';
import { getSchemaDetection } from './settings';
import { isSchemaText, type SchemaDetection } from '../core/schemaDetection';
import { isMetaSchemaTarget } from './dialectSources';

interface Verdict {
  version: number;
  languageId: string;
  path: string;
  detection: SchemaDetection;
  isSchema: boolean;
}

const verdicts = new WeakMap<vscode.TextDocument, Verdict>();

export function isJsonSchemaFile(document?: vscode.TextDocument): boolean {
  if (!document) { return false; }
  const detection = getSchemaDetection();
  const path = document.uri?.path ?? '';
  const { version, languageId } = document;
  const cached = verdicts.get(document);
  if (cached && cached.version === version && cached.languageId === languageId
    && cached.path === path && cached.detection === detection) {
    return cached.isSchema;
  }
  // F34-FR-14 — a `$schema` naming a custom meta-schema (read from disk or
  // the cache, never the network) also makes the document a schema.
  const fsPath = document.uri?.fsPath ?? path;
  const isSchema = isSchemaText(document.getText(), languageId, path, detection, ref => isMetaSchemaTarget(ref, fsPath));
  // Only a real document has a version that changes with its text; anything
  // else (a stub, a virtual document without one) is decided afresh each time.
  if (typeof version === 'number') {
    verdicts.set(document, { version, languageId, path, detection, isSchema });
  }
  return isSchema;
}
