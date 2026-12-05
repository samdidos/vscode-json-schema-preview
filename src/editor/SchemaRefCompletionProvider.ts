// F13-FR-14..16 — `$ref` completion: VS Code glue over refCompletion.ts.
// Offline and in-process: candidates come from the open document and from
// schema files already on disk; remote references are never fetched.
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { refCandidates, refCompletionContext } from '../core/refCompletion';
import { parseRef, parseSchemaText, refKind } from '../core/schemaPointer';
import { isJsonSchemaFile } from './schemaDocuments';
import { languageForSchemaSource } from '../core/languages';
import { isSchemaFileCandidate } from '../core/workspaceValidation';

const SELECTOR: vscode.DocumentSelector = [
  { language: 'json' }, { language: 'jsonc' }, { language: 'yaml' }, { language: 'yml' },
];

/** Same discovery rule as the F04 picker (SchemaBindingManager.findWorkspaceSchemas). */
const SCHEMA_GLOB = '**/*.{json,yaml,yml}';
const SCHEMA_EXCLUDE = '{**/node_modules/**,**/dist/**,**/.git/**}';
const MAX_FILES = 500;
/** How long a workspace scan is reused across keystrokes. */
const FILE_LIST_TTL_MS = 10_000;
/** A referenced file larger than this offers no targets (F13-FR-15). */
const MAX_REF_FILE_BYTES = 1024 * 1024;

export class SchemaRefCompletionProvider implements vscode.CompletionItemProvider {
  private fileList: { at: number; files: Promise<string[]> } | undefined;

  constructor(private readonly now: () => number = Date.now) {}

  static register(): vscode.Disposable {
    // `"` and `'` open a value, `#` starts a fragment, `/` steps into a pointer
    // or a directory (F13-FR-16).
    return vscode.languages.registerCompletionItemProvider(
      SELECTOR, new SchemaRefCompletionProvider(), '"', "'", '#', '/',
    );
  }

  async provideCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): Promise<vscode.CompletionItem[] | undefined> {
    if (document.uri.scheme !== 'file') { return undefined; }
    const text = document.getText();
    const offset = document.offsetAt(position);
    // Cheap guard first: `"` is a trigger character, so this runs on every
    // quote typed in any JSON/YAML file. A `$ref` value sits on its key's line;
    // or, when a formatter wraps it, on the line before; anywhere else, skip
    // the schema check and the parse altogether.
    const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
    const prevLineStart = lineStart > 0 ? text.lastIndexOf('\n', lineStart - 2) + 1 : 0;
    if (!text.slice(prevLineStart, offset).includes('$ref')) { return undefined; }
    if (!isJsonSchemaFile(document)) { return undefined; }
    const ctx = refCompletionContext(text, document.languageId, offset);
    if (!ctx) { return undefined; }

    const dir = path.dirname(document.uri.fsPath);
    const needFiles = !ctx.prefix.includes('#');
    const files = needFiles ? await this.relativeSchemaFiles(document.uri.fsPath) : [];
    // After `<file>#`, read that file off the extension host's hot path:
    // asynchronously, and only up to a size cap.
    const referenced = !needFiles && refKind(ctx.prefix) === 'relative'
      ? await loadSchemaFile(path.resolve(dir, parseRef(ctx.prefix).uri))
      : undefined;
    const candidates = refCandidates(
      ctx.prefix,
      parseSchemaText(text, document.languageId),
      files,
      () => referenced,
    );

    const range = new vscode.Range(document.positionAt(ctx.contentStart), document.positionAt(ctx.contentEnd));
    return candidates.map((c, i) => {
      const item = new vscode.CompletionItem(
        c.value,
        c.kind === 'file' ? vscode.CompletionItemKind.File : vscode.CompletionItemKind.Reference,
      );
      item.range = range;
      item.filterText = c.value;
      item.insertText = c.value;
      // Keep document order: local targets first, then files (F13-FR-15).
      item.sortText = String(i).padStart(5, '0');
      item.detail = c.kind === 'file' ? 'schema file' : '$ref target';
      return item;
    });
  }

  /** Other workspace schema files, relative to `selfPath`'s directory, POSIX-style. */
  private async relativeSchemaFiles(selfPath: string): Promise<string[]> {
    const t = this.now();
    if (!this.fileList || t - this.fileList.at > FILE_LIST_TTL_MS) {
      this.fileList = { at: t, files: discoverSchemaFiles() };
    }
    const dir = path.dirname(selfPath);
    return (await this.fileList.files)
      .filter(f => path.resolve(f) !== path.resolve(selfPath))
      .map(f => toRelativeRef(dir, f))
      .filter((f): f is string => f !== undefined)
      .sort((a, b) => a.localeCompare(b));
  }
}

/**
 * `./x.json` / `../y/z.json` from `fromDir` to `file`, always with `/`, or
 * `undefined` when no relative path exists (another Windows drive), since
 * `./D:/x.json` would be a broken reference (F13-FR-15).
 */
export function toRelativeRef(fromDir: string, file: string, p: Pick<typeof path, 'relative' | 'isAbsolute' | 'sep'> = path): string | undefined {
  const raw = p.relative(fromDir, file);
  if (p.isAbsolute(raw)) { return undefined; }
  const rel = raw.split(p.sep).join('/');
  return rel.startsWith('../') ? rel : `./${rel}`;
}

async function discoverSchemaFiles(): Promise<string[]> {
  const uris = await vscode.workspace.findFiles(SCHEMA_GLOB, SCHEMA_EXCLUDE, MAX_FILES);
  const hits = await Promise.all(uris.map(async uri => {
    try {
      const raw = await fs.promises.readFile(uri.fsPath, 'utf-8');
      return isSchemaFileCandidate(uri.fsPath, raw) ? uri.fsPath : undefined;
    } catch {
      return undefined;
    }
  }));
  return hits.filter((f): f is string => f !== undefined);
}

/**
 * Parse `file`, or `undefined` when it is unreadable or over the size cap.
 * One open handle and one bounded read, with no separate size check: a
 * stat-then-read pair could see a file swapped or grown in between.
 */
async function loadSchemaFile(file: string): Promise<unknown> {
  let handle: fs.promises.FileHandle | undefined;
  try {
    handle = await fs.promises.open(file, 'r');
    const buffer = Buffer.alloc(MAX_REF_FILE_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) { break; }
      length += bytesRead;
    }
    if (length > MAX_REF_FILE_BYTES) { return undefined; }
    return parseSchemaText(buffer.toString('utf-8', 0, length), languageForSchemaSource(file));
  } catch {
    return undefined;
  } finally {
    await handle?.close();
  }
}
