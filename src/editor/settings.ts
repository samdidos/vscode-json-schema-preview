import * as vscode from 'vscode';

// Default timeouts (ms). These mirror the `default` values declared for the
// matching settings in package.json and the budgets in specs/S03-performance.md
// (S03-SR-11 render subprocess, S03-SR-12 remote fetch).
export const DEFAULT_RENDER_TIMEOUT_MS = 30_000;
export const DEFAULT_REMOTE_FETCH_TIMEOUT_MS = 30_000;

// Floor for any user-configured timeout. A mistyped tiny value (e.g. 10 ms)
// would otherwise make every render or fetch fail instantly (S03-SR-14).
export const MIN_TIMEOUT_MS = 1_000;

/**
 * Clamp a user-supplied timeout to a sane range. Returns `fallback` when the
 * value is missing, non-numeric, or non-positive; otherwise the integer value
 * clamped up to `min`.
 */
export function resolveTimeoutMs(raw: unknown, fallback: number, min = MIN_TIMEOUT_MS): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return fallback;
  }
  return Math.max(min, Math.floor(raw));
}

/** Configured timeout (ms) for the `json-schema-for-humans` render subprocess. */
export function getRenderTimeoutMs(): number {
  const cfg = vscode.workspace.getConfiguration('jsonschema.preview');
  return resolveTimeoutMs(cfg.get<number>('renderTimeout'), DEFAULT_RENDER_TIMEOUT_MS);
}

/** Configured timeout (ms) for outbound remote-schema HTTP fetches. */
export function getRemoteFetchTimeoutMs(): number {
  const cfg = vscode.workspace.getConfiguration('jsonschema');
  return resolveTimeoutMs(cfg.get<number>('remoteFetchTimeout'), DEFAULT_REMOTE_FETCH_TIMEOUT_MS);
}

/** Preview rendering engine (F01-FR-27). */
export type PreviewRenderer = 'auto' | 'builtin';

/**
 * Resolve the `jsonschema.preview.renderer` setting (F01-FR-27). `builtin`
 * forces the dependency-free built-in renderer and skips Python entirely;
 * anything else (including a missing or unrecognised value) defaults to
 * `auto` — use `json-schema-for-humans` when available, fall back otherwise.
 */
export function getPreviewRenderer(): PreviewRenderer {
  const cfg = vscode.workspace.getConfiguration('jsonschema.preview');
  return cfg.get<string>('renderer') === 'builtin' ? 'builtin' : 'auto';
}

/** Whether the preview panel's scroll position follows the editor (F28-FR-01; default true). */
export function getSyncScrollEnabled(): boolean {
  const cfg = vscode.workspace.getConfiguration('jsonschema.preview');
  return cfg.get<boolean>('syncScroll') !== false;
}

/** Whether the outline expands `$ref` targets inline (F31-FR-10; default false). */
export function getOutlineExpandRefs(): boolean {
  return vscode.workspace.getConfiguration('jsonschema.outline').get<boolean>('expandRefs') === true;
}

/** Whether schema linting is enabled (F17-FR-03; default true). */
export function getLintEnabled(): boolean {
  const cfg = vscode.workspace.getConfiguration('jsonschema.lint');
  return cfg.get<boolean>('enabled') !== false;
}

/** Per-rule severity overrides for schema linting (F17-FR-03). */
export function getLintRuleSeverities(): Record<string, string> {
  const cfg = vscode.workspace.getConfiguration('jsonschema.lint');
  const rules = cfg.get<Record<string, string>>('rules');
  return rules && typeof rules === 'object' ? rules : {};
}

/** The built-in public SchemaStore catalog (F12-FR-03). */
export const SCHEMASTORE_CATALOG_URL = 'https://www.schemastore.org/api/json/catalog.json';

/**
 * Resolve the enabled schema-catalog source URLs (F12-FR-03/04): the public
 * SchemaStore catalog (unless disabled) followed by any user-configured
 * private catalogs.
 */
export function getCatalogSources(): string[] {
  const cfg = vscode.workspace.getConfiguration('jsonschema.catalog');
  const sources: string[] = [];
  if (cfg.get<boolean>('useSchemaStore') !== false) {
    sources.push(SCHEMASTORE_CATALOG_URL);
  }
  const extra = cfg.get<unknown>('sources');
  if (Array.isArray(extra)) {
    sources.push(...extra.filter((s): s is string => typeof s === 'string' && s.trim() !== ''));
  }
  return sources;
}

/** Automatic cache-revalidation policy (F08-FR-14). */
export type CacheAutoRefresh = 'off' | 'onOpen' | 'daily';

/**
 * Read the `jsonschema.cache.autoRefresh` setting, defaulting to `off` for any
 * missing or unrecognised value so an invalid config never enables background
 * network activity unexpectedly.
 */
export function getCacheAutoRefresh(): CacheAutoRefresh {
  const cfg = vscode.workspace.getConfiguration('jsonschema.cache');
  const value = cfg.get<string>('autoRefresh');
  return value === 'onOpen' || value === 'daily' ? value : 'off';
}

/**
 * Scan cap for the Validate Workspace command (F20-FR-03). Missing,
 * non-numeric, or non-positive values fall back to the default (2000),
 * mirroring the timeout-clamping policy above.
 */
export function getWorkspaceValidationMaxFiles(): number {
  const cfg = vscode.workspace.getConfiguration('jsonschema.workspaceValidation');
  const raw = cfg.get<number>('maxFiles');
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) { return 2000; }
  return Math.floor(raw);
}

/** Default fetch depth for opt-in $ref graph resolution (F24-FR-10). */
export const DEFAULT_REF_GRAPH_MAX_DEPTH = 3;

/**
 * How many documents deep the $ref graph's opt-in resolution step follows
 * external refs before leaving the rest as unfetched terminal nodes
 * (F24-FR-10). Missing, non-numeric, or non-positive values fall back to the
 * default (3).
 */
export function getRefGraphMaxDepth(): number {
  const cfg = vscode.workspace.getConfiguration('jsonschema.refGraph');
  const raw = cfg.get<number>('maxDepth');
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) { return DEFAULT_REF_GRAPH_MAX_DEPTH; }
  return Math.floor(raw);
}

// ── AI assistance (F32 / S20) ────────────────────────────────────────────────

/**
 * Whether AI assistance is enabled (F32-FR-01 / S20-SR-01). Defaults to
 * **false**: no code path may reach a model request until the user has
 * explicitly opted in.
 */
export function getAiEnabled(): boolean {
  // Only the user's own settings count: a repository's `.vscode/settings.json`
  // must not be able to opt its users in (S20-SR-01). The manifest declares the
  // setting `application`-scoped too; reading the global value alone keeps the
  // guarantee whatever the host does with that declaration.
  const inspected = vscode.workspace.getConfiguration('jsonschema.ai').inspect<boolean>('enabled');
  return inspected?.globalValue === true;
}

/**
 * Which available language model the AI commands use (F32-FR-02): matched
 * case-insensitively against a model's id, family or name. Empty when unset.
 * User settings only, like the opt-in.
 */
export function getAiModelPreference(): string {
  const inspected = vscode.workspace.getConfiguration('jsonschema.ai').inspect<string>('model');
  return typeof inspected?.globalValue === 'string' ? inspected.globalValue.trim() : '';
}

export const DEFAULT_AI_MAX_ATTEMPTS = 3;

/** Attempts the verified-generation loop makes before giving up (F32-FR-04). */
export function getAiMaxAttempts(): number {
  const cfg = vscode.workspace.getConfiguration('jsonschema.ai');
  const raw = cfg.get<number>('maxAttempts');
  if (typeof raw !== 'number' || !Number.isFinite(raw)) { return DEFAULT_AI_MAX_ATTEMPTS; }
  return Math.min(5, Math.max(1, Math.trunc(raw)));
}

// ── Validate on save (F03-FR-17) ─────────────────────────────────────────────

export type ValidateOnSave = 'off' | 'bound' | 'always';

/**
 * When to re-validate a data file on save (F03-FR-17). `off` (the default)
 * keeps validation an explicit action; `bound` covers files with a resolved
 * binding; `always` also covers natively-resolved (auto) bindings.
 */
export function getValidateOnSave(): ValidateOnSave {
  const cfg = vscode.workspace.getConfiguration('jsonschema.validation');
  const raw = cfg.get<string>('onSave');
  return raw === 'bound' || raw === 'always' ? raw : 'off';
}

// ── Compatibility CodeLens (F26-FR-07) ───────────────────────────────────────

/** Whether the breaking-change CodeLens is shown on schema files (default true). */
export function getCompatCodeLensEnabled(): boolean {
  const cfg = vscode.workspace.getConfiguration('jsonschema.compat');
  return cfg.get<boolean>('codeLens') !== false;
}

/** F15-FR-14 — resolve external `$ref`s before comparing (default off). */
export function getDiffDeep(): boolean {
  return vscode.workspace.getConfiguration('jsonschema.diff').get<boolean>('deep') === true;
}

// ── Schema detection (F34-FR-13) ─────────────────────────────────────────────

import type { SchemaDetection } from '../core/schemaDetection';
export type { SchemaDetection };

/**
 * How far beyond a meta-`$schema` declaration detection is allowed to infer
 * (F34-FR-13). `auto` uses the file name and the structural heuristic as well;
 * `filename` drops the structural one; `strict` uses the declaration alone.
 *
 * Unrecognised values fall back to `auto` rather than to the narrowest level:
 * a typo in the setting should not silently strip the toolbar off every schema
 * file in the workspace, which is what `strict` would do to a project whose
 * schemas are still being written.
 */
export function getSchemaDetection(): SchemaDetection {
  const cfg = vscode.workspace.getConfiguration('jsonschema');
  const raw = cfg.get<string>('schemaDetection');
  return raw === 'filename' || raw === 'strict' ? raw : 'auto';
}

/** Whether saving a schema re-validates the workspace data bound to it (F20-FR-10; default false). */
export function getValidationOnSchemaChange(): boolean {
  return vscode.workspace.getConfiguration('jsonschema.validation').get<boolean>('onSchemaChange') === true;
}

/** Whether saving a schema re-runs the test suites guarding it (F29-FR-15; default false). */
export function getTestsOnSave(): boolean {
  return vscode.workspace.getConfiguration('jsonschema.tests').get<boolean>('onSave') === true;
}
