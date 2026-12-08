// F26-FR-07/08 — the passive surface for the compatibility verdict: a CodeLens
// on a schema's first line reading how many breaking changes it carries against
// its Git baseline, so "can I ship this?" is visible while editing rather than
// only on demand.
//
// The classification comes from the same `schemaDiff`/`schemaCompat` modules the
// command and the CLI use — never a second implementation (F26-FR-07).

import * as vscode from 'vscode';
import { diffSchemas, summarise } from '../core/schemaDiff';
import { compatibilityVerdict } from '../core/schemaCompat';
import { parseSchemaText } from '../core/schemaPointer';
import { isJsonSchemaFile } from './schemaDocuments';
import { languageForSchemaSource } from '../core/languages';
import { getCompatCodeLensEnabled, getDiffDeep } from './settings';
import { ALL_LANGS } from '../core/languages';
import { deepDiffSchemas } from '../core/deepDiff';
import type { DiffEntry } from '../core/schemaDiff';
import type { SchemaCache } from './SchemaCache';
import { gitRepository, readAtHead, readFromDisk, sideResolver, type GitRepository, type RemoteText } from './deepDiffSides';

/** Debounce window for recomputation; typing must never wait on a diff. */
const RECOMPUTE_DEBOUNCE_MS = 800;

interface LensState {
  /** Breaking-change count, or undefined when there is no baseline / no change. */
  breaking?: number;
  /** Document version the state was computed for. */
  version: number;
}

/** Content of `doc` at Git HEAD, or undefined when git has no version of it. */
async function gitHeadContent(repo: GitRepository | undefined, doc: vscode.TextDocument): Promise<string | undefined> {
  try {
    return repo ? await repo.show('HEAD', doc.uri.fsPath) : undefined;
  } catch {
    return undefined;
  }
}

/** Deep mode for the lens (F15-FR-14): the HEAD side's references at HEAD, the current side's on disk. */
interface DeepLens {
  repo: GitRepository;
  /** Remote references from the cache only: a lens never waits on the network. */
  remote: RemoteText;
}

/**
 * Count the breaking changes between a baseline and the current text, or
 * `undefined` when either side does not parse.
 */
export async function countBreaking(
  baselineText: string,
  currentText: string,
  fsPath: string,
  deep?: DeepLens,
): Promise<number | undefined> {
  const languageId = languageForSchemaSource(fsPath);
  const baseline = parseSchemaText(baselineText, languageId);
  const current = parseSchemaText(currentText, languageId);
  if (baseline === undefined || current === undefined) { return undefined; }
  let entries: DiffEntry[];
  try {
    entries = deep
      ? await deepDiffSchemas(
        { schema: baseline, rootId: fsPath, resolve: sideResolver(fsPath, readAtHead(deep.repo), deep.remote) },
        { schema: current, rootId: fsPath, resolve: sideResolver(fsPath, readFromDisk, deep.remote) },
      )
      : diffSchemas(baseline, current);
  } catch {
    return undefined;
  }
  if (!entries.length) { return undefined; }
  const verdict = compatibilityVerdict(entries);
  return verdict.compatible ? 0 : summarise(entries).breaking;
}

export class CompatCodeLensProvider implements vscode.CodeLensProvider {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.changed.event;

  /** Last computed state per document, reused while a recompute is in flight. */
  private readonly states = new Map<string, LensState>();
  private readonly timers = new Map<string, NodeJS.Timeout>();

  constructor(private readonly cache?: SchemaCache) {}

  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    if (!getCompatCodeLensEnabled() || !isJsonSchemaFile(document)) { return []; }

    const key = document.uri.toString();
    const state = this.states.get(key);

    // F26-FR-08 — never block typing: schedule a recompute and serve whatever
    // the previous one produced in the meantime.
    if (!state || state.version !== document.version) { this.schedule(document); }
    if (state?.breaking === undefined) { return []; }

    const range = new vscode.Range(0, 0, 0, 0);
    const count = state.breaking;
    return [new vscode.CodeLens(range, {
      title: count === 0
        ? '$(check) Backward-compatible vs HEAD'
        : `$(warning) ${count} breaking change${count === 1 ? '' : 's'} vs HEAD`,
      command: 'jsonschema.diffSchema',
      tooltip: 'Open the full schema diff report',
    })];
  }

  private schedule(document: vscode.TextDocument): void {
    const key = document.uri.toString();
    const pending = this.timers.get(key);
    if (pending) { clearTimeout(pending); }
    this.timers.set(key, setTimeout(() => {
      this.timers.delete(key);
      void this.recompute(document);
    }, RECOMPUTE_DEBOUNCE_MS));
  }

  private async recompute(document: vscode.TextDocument): Promise<void> {
    const key = document.uri.toString();
    const version = document.version;
    let breaking: number | undefined;
    const repo = await gitRepository(document.uri);
    const baseline = await gitHeadContent(repo, document);
    if (baseline !== undefined) {
      const cache = this.cache;
      const deep = repo && getDiffDeep()
        ? {
          repo,
          remote: async (url: string) => {
            const cached = cache?.readCached(url);
            if (cached === undefined) { throw new Error('not cached locally'); }
            return cached;
          },
        }
        : undefined;
      breaking = await countBreaking(baseline, document.getText(), document.uri.fsPath, deep);
    }
    const previous = this.states.get(key);
    this.states.set(key, { breaking, version });
    if (previous?.breaking !== breaking) { this.changed.fire(); }
  }

  dispose(): void {
    for (const timer of this.timers.values()) { clearTimeout(timer); }
    this.timers.clear();
    this.changed.dispose();
  }
}

export function registerCompatCodeLens(context: vscode.ExtensionContext, cache?: SchemaCache): void {
  const provider = new CompatCodeLensProvider(cache);
  context.subscriptions.push(
    provider,
    vscode.languages.registerCodeLensProvider(
      ALL_LANGS.map(language => ({ language, scheme: 'file' })),
      provider,
    ),
  );
}
