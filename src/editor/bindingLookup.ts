// F04-FR-14 / F10 / F13-FR-11 — which schema an editor document is bound to:
// through `json.schemas` / `yaml.schemas` settings at any scope, or through its
// own inline `$schema`. Read by validation, navigation, coverage, the status bar
// and every other feature that needs "this document's schema", so it lives on
// its own rather than inside the binding manager that writes bindings.
import * as vscode from 'vscode';
import * as path from 'path';
import { inlineSchemaReference, type InlineSchemaReference } from '../core/inlineSchema';
import { normalise, matchesFile } from '../core/bindingPatterns';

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
