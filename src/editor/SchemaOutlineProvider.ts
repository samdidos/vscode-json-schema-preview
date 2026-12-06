// F31 — document-symbol provider. Thin wiring: `buildOutline` does the work and
// this maps its symbol tree onto VS Code's, lighting up the Outline view,
// breadcrumbs, Go-to-Symbol and sticky scroll from one contribution.

import * as vscode from 'vscode';
import * as path from 'path';
import { closeSync, openSync, readSync } from 'fs';
import { buildOutline, type OutlineFile, type OutlineKind, type OutlineNode } from '../core/schemaOutline';
import { isJsonSchemaFile } from './schemaDocuments';
import { ALL_LANGS, languageForSchemaSource } from '../core/languages';
import { getOutlineExpandRefs } from './settings';
import { MAX_FILE_BYTES } from '../core/workspaceValidation';

/**
 * F31-FR-11 — read a relative-file `$ref` target named in `fromId` (or in the
 * outlined document), synchronously and in-process: the builder stops asking
 * once its budget is spent, but one read cannot be interrupted, so a file
 * over {@link MAX_FILE_BYTES} is not used at all. Only `file:` documents
 * have a directory to resolve against.
 */
function fileLoader(document: vscode.TextDocument): (ref: string, fromId: string | undefined) => OutlineFile | undefined {
  return (ref, fromId) => {
    if (fromId === undefined && document.uri.scheme !== 'file') { return undefined; }
    const base = fromId ?? document.uri.fsPath;
    const id = path.resolve(path.dirname(base), decodeURIComponent(ref));
    const text = readCapped(id, MAX_FILE_BYTES);
    return text === undefined ? undefined : { id, text, languageId: languageForSchemaSource(id) };
  };
}

/**
 * The file at `file` as UTF-8, or undefined when it holds more than `max`
 * bytes. The size is judged by what one open handle actually yields — at most
 * `max + 1` bytes are read — never by a separate `stat`, which the file could
 * outgrow between the check and the read.
 */
const READ_CHUNK_BYTES = 64 * 1024;

function readCapped(file: string, max: number): string | undefined {
  const fd = openSync(file, 'r');
  try {
    // Read in small chunks, so a small file costs a small buffer: the outline
    // is rebuilt as the user types.
    const chunks: Buffer[] = [];
    let length = 0;
    for (;;) {
      const chunk = Buffer.alloc(Math.min(READ_CHUNK_BYTES, max + 1 - length));
      const n = readSync(fd, chunk, 0, chunk.length, null);
      if (n === 0) { break; }
      chunks.push(chunk.subarray(0, n));
      length += n;
      if (length > max) { return undefined; }
    }
    return Buffer.concat(chunks, length).toString('utf-8');
  } finally {
    closeSync(fd);
  }
}

/** F31-FR-08 — schema types onto the editor's symbol icons. */
const KIND_MAP: Record<OutlineKind, vscode.SymbolKind> = {
  schema: vscode.SymbolKind.File,
  section: vscode.SymbolKind.Namespace,
  object: vscode.SymbolKind.Object,
  array: vscode.SymbolKind.Array,
  string: vscode.SymbolKind.String,
  number: vscode.SymbolKind.Number,
  boolean: vscode.SymbolKind.Boolean,
  null: vscode.SymbolKind.Null,
  ref: vscode.SymbolKind.Interface,
  unknown: vscode.SymbolKind.Field,
};

export class SchemaOutlineProvider implements vscode.DocumentSymbolProvider {
  provideDocumentSymbols(document: vscode.TextDocument): vscode.DocumentSymbol[] {
    // F31-FR-09 — data files keep the editor's own JSON outline.
    if (!isJsonSchemaFile(document)) { return []; }
    const fallback = document.uri.path.split('/').pop() || 'schema';
    const expandRefs = getOutlineExpandRefs();
    return buildOutline(document.getText(), document.languageId, fallback, {
      expandRefs,
      loadFile: expandRefs ? fileLoader(document) : undefined,
    }).map(node => toSymbol(node, document));
  }
}

function toSymbol(node: OutlineNode, document: vscode.TextDocument): vscode.DocumentSymbol {
  const range = new vscode.Range(
    document.positionAt(node.span.start),
    document.positionAt(node.span.end),
  );
  const selection = new vscode.Range(
    document.positionAt(node.selectionSpan.start),
    document.positionAt(node.selectionSpan.end),
  );
  const symbol = new vscode.DocumentSymbol(
    node.name,
    node.detail,
    KIND_MAP[node.kind] ?? vscode.SymbolKind.Field,
    range,
    // VS Code requires the selection range to sit inside the full range; a
    // degenerate span (an empty document, a YAML node with no key range) would
    // otherwise make the whole outline disappear.
    range.contains(selection) ? selection : range,
  );
  symbol.children = node.children.map(child => toSymbol(child, document));
  return symbol;
}

export function registerSchemaOutline(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.languages.registerDocumentSymbolProvider(
      ALL_LANGS.map(language => ({ language, scheme: 'file' })),
      new SchemaOutlineProvider(),
      { label: 'JSON Schema' },
    ),
  );
}
