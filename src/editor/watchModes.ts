// #246 — the VS Code half shared by the watch modes (F14-FR-13, F20-FR-10,
// F29-FR-15): reading schemas from disk for dependency checks, and a debounced
// save listener. The dependency logic itself lives in core/watchDeps.
import * as vscode from 'vscode';
import { readRegularFile } from './localRead';
import { parseSchemaText } from '../core/schemaPointer';
import { languageForSchemaSource } from '../core/languages';
import { isSuitePath } from '../core/schemaTests';
import { createDebouncer, WATCH_DEBOUNCE_MS, type Timers } from '../core/watchDeps';
import { isMetaSchemaRef } from '../core/workspaceValidation';
import { findBoundSchemaPath, extractInlineSchemaUrl } from './bindingLookup';

/** Read and parse the schema at an absolute path; throws when it cannot. */
export async function readSchemaFromDisk(absPath: string): Promise<unknown> {
  // S01-SR-12 — a referenced path is document content.
  const schema = parseSchemaText(await readRegularFile(absPath), languageForSchemaSource(absPath));
  if (schema === undefined) { throw new Error('the schema does not parse'); }
  return schema;
}

const SCHEMA_LANGUAGES = new Set(['json', 'jsonc', 'yaml', 'yml']);

/**
 * Whether a saved document could be a schema or a document a schema
 * references: a JSON/YAML file on disk that is neither a test suite nor a
 * data file bound to a schema. Detection is
 * deliberately loose — a referenced fragment rarely looks like a schema — the
 * dependency check decides.
 */
export function mayBeSchemaSource(doc: vscode.TextDocument): boolean {
  return doc.uri.scheme === 'file' && SCHEMA_LANGUAGES.has(doc.languageId) && !isSuitePath(doc.uri.fsPath)
    && !isBoundData(doc);
}

/**
 * A data file bound to a schema — through settings, or an inline `$schema`
 * that names no meta-schema (F20-FR-02). Saving one starts no workspace scan:
 * it is data, and validation on save already covers it.
 */
function isBoundData(doc: vscode.TextDocument): boolean {
  try {
    if (findBoundSchemaPath(doc)) { return true; }
    const inline = extractInlineSchemaUrl(doc);
    return inline !== undefined && !isMetaSchemaRef(inline);
  } catch {
    return false; // undecidable: let the dependency check decide
  }
}

/**
 * React to saves of possible schema sources while `enabled()` holds: the
 * paths saved within the debounce window are handed to `run` together, off
 * the typing path. A failing run is swallowed — a watch never interrupts.
 */
export function watchSchemaSaves(
  context: vscode.ExtensionContext,
  enabled: () => boolean,
  run: (changed: string[]) => Promise<unknown>,
  timers?: Timers,
): void {
  const debouncer = createDebouncer<string>((_key, changed) => {
    run(changed).catch(() => { /* a watch run never surfaces as an error */ });
  }, WATCH_DEBOUNCE_MS, timers);
  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument(doc => {
      if (mayBeSchemaSource(doc) && enabled()) { debouncer.push('save', doc.uri.fsPath); }
    }),
    { dispose: () => debouncer.dispose() },
  );
}
