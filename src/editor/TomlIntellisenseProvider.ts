// F19 — TOML schema IntelliSense, the VS Code glue. Thin wrapper over the
// pure functions in tomlIntellisense.ts: completion and hover providers for
// TOML documents with an inline `$schema` binding (F11-FR-15). Schema loading
// is strictly I/O-passive — local files from disk, remote schemas from the
// F08 cache only, never a fetch (F19-FR-02, F19-NFR-02) — and every failure
// path returns "no results" rather than any error UI.
import * as vscode from 'vscode';
import * as fs from 'fs';
import {
  tomlPositionContext,
  keyCompletionsAt,
  valueCompletionsAt,
  tomlKeyAt,
  hoverMarkdownAt,
  type RefResolver,
} from '../core/tomlIntellisense';
import { extractInlineSchemaUrl } from './bindingLookup';
import { parseSchemaText, parseRef, refKind, parseJsonPointer, resolvePointer } from '../core/schemaPointer';
import { SchemaCache } from './SchemaCache';
import { SchemaAuthManager } from './SchemaAuthManager';
import { computeTargetId } from '../core/refTargets';
import { languageForSchemaSource } from '../core/languages';
import { renderTomlKey } from '../core/dataFixToml';

/** A loaded schema plus its position-independent ref resolver. */
interface LoadedSchema {
  root: unknown;
  resolveRef: RefResolver;
}

/** A parsed schema document and what it was parsed from: a local file's
 *  (or remote schema's cache entry's) modification time. A changed stamp
 *  means the document is read and parsed again (F19-NFR-02). */
interface ParsedDoc {
  stamp: number;
  value: unknown;
}

/** `$ref`s in a document loaded from `baseId`, rewritten to absolute ids so a
 *  `#/…` or relative reference inside another file resolves in that file, not
 *  in the schema that referenced it (F19-FR-06). */
export function rebaseRefs(node: unknown, baseId: string): unknown {
  if (Array.isArray(node)) { return node.map(item => rebaseRefs(item, baseId)); }
  if (node === null || typeof node !== 'object') { return node; }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === '$ref' && typeof value === 'string') {
      const { uri, fragment } = parseRef(value);
      out[key] = `${uri ? computeTargetId(uri, baseId) : baseId}${fragment}`;
    } else {
      out[key] = rebaseRefs(value, baseId);
    }
  }
  return out;
}

export class TomlIntellisenseProvider implements vscode.CompletionItemProvider, vscode.HoverProvider {
  constructor(private readonly cache: SchemaCache) {}

  private readonly docs = new Map<string, ParsedDoc>();

  /** Register both providers for TOML documents (F19-FR-01). */
  static register(cache: SchemaCache): vscode.Disposable[] {
    const provider = new TomlIntellisenseProvider(cache);
    return [
      vscode.languages.registerCompletionItemProvider(
        { language: 'toml' }, provider, '.', '=', '"',
      ),
      vscode.languages.registerHoverProvider({ language: 'toml' }, provider),
    ];
  }

  // ── Completions (F19-FR-03/04/05) ────────────────────────────────────────

  provideCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): vscode.CompletionItem[] | undefined {
    const loaded = this.loadSchema(document);
    if (!loaded) { return undefined; }
    const ctx = tomlPositionContext(document.getText(), document.offsetAt(position));

    if (ctx.mode === 'value') {
      // F19-FR-04: the completion replaces what has been typed of the value,
      // an opening quote included, instead of being appended after it.
      const range = ctx.valueStart !== undefined && ctx.valueStart <= document.offsetAt(position)
        ? new vscode.Range(document.positionAt(ctx.valueStart), position)
        : undefined;
      return valueCompletionsAt(loaded.root, ctx, loaded.resolveRef).map(v => {
        const item = new vscode.CompletionItem(v.text, vscode.CompletionItemKind.Value);
        if (range) { item.range = range; item.filterText = v.text; }
        if (v.description) { item.documentation = new vscode.MarkdownString(v.description); }
        return item;
      });
    }

    return keyCompletionsAt(loaded.root, ctx, loaded.resolveRef).map(k => {
      const item = new vscode.CompletionItem(k.name, vscode.CompletionItemKind.Field);
      // F19-FR-03: a key that is not a bare key is inserted quoted.
      const key = renderTomlKey(k.name);
      if (key !== k.name) { item.insertText = key; }
      item.detail = k.required ? `${k.typeLabel} (required)` : k.typeLabel;
      if (k.description) { item.documentation = new vscode.MarkdownString(k.description); }
      // F19-FR-05: required properties sort before optional ones.
      item.sortText = `${k.required ? '0' : '1'}${k.name}`;
      return item;
    });
  }

  // ── Hover (F19-FR-07) ────────────────────────────────────────────────────

  provideHover(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): vscode.Hover | undefined {
    const loaded = this.loadSchema(document);
    if (!loaded) { return undefined; }
    const keyPath = tomlKeyAt(document.getText(), document.offsetAt(position));
    if (!keyPath) { return undefined; }
    const markdown = hoverMarkdownAt(loaded.root, keyPath, loaded.resolveRef);
    return markdown ? new vscode.Hover(new vscode.MarkdownString(markdown)) : undefined;
  }

  // ── Schema loading (F19-FR-01/02) ────────────────────────────────────────

  private loadSchema(document: vscode.TextDocument): LoadedSchema | undefined {
    const ref = extractInlineSchemaUrl(document);
    if (!ref) { return undefined; }

    const schemaPath = computeTargetId(ref, document.uri.fsPath);
    const root = this.parsedDoc(schemaPath);
    if (root === undefined) { return undefined; }

    // F19-FR-06: `$ref`s resolve with F13 semantics — local pointer within
    // the schema, relative file next to the schema, cached remote — with all
    // reads best-effort and no network (F19-NFR-02). computeTargetId is the
    // same target-id logic F14's bundler and the F16 sample-data resolver use.
    // Another document's own refs were rebased to absolute ids when it was
    // loaded, so they resolve in that document.
    const resolveRef: RefResolver = (r: string): unknown => {
      const { uri, fragment } = parseRef(r);
      const segments = parseJsonPointer(fragment);
      const kind = refKind(r);
      if (kind === 'local') { return resolvePointer(root, segments); }
      const targetId = kind === 'remote' ? (uri || r) : computeTargetId(uri, schemaPath);
      const target = targetId === schemaPath ? root : this.parsedDoc(targetId);
      return target === undefined ? undefined : resolvePointer(target, segments);
    };

    return { root, resolveRef };
  }

  /** The parsed document at `id`, read again only when it changed: the
   *  modification time of the file (a local schema, or a remote schema's F08
   *  cache entry) is checked, not its contents re-read on every keystroke. */
  private parsedDoc(id: string): unknown {
    const remote = SchemaAuthManager.isRemoteUrl(id);
    const file = remote ? this.cache.getCachedPath(id) : id;
    if (!file) { return undefined; }
    let stamp: number;
    try {
      stamp = fs.statSync(file).mtimeMs;
    } catch {
      return undefined;
    }
    const known = this.docs.get(id);
    if (known && known.stamp === stamp) { return known.value; }
    const text = this.readCacheOrDisk(id);
    if (text === undefined) { return undefined; }
    const parsed = parseSchemaText(text, languageForSchemaSource(id));
    const value = parsed === undefined ? undefined : rebaseRefs(parsed, id);
    this.docs.set(id, { stamp, value });
    return value;
  }

  /** Local schemas read from disk; remote schemas from the F08 cache only —
   *  never a fetch (F19-FR-02, F19-NFR-02). */
  private readCacheOrDisk(id: string): string | undefined {
    if (SchemaAuthManager.isRemoteUrl(id)) { return this.cache.readCached(id); }
    try {
      return fs.readFileSync(id, 'utf-8');
    } catch {
      return undefined;
    }
  }
}
