// F33-FR-15 — the Marketplace route for the MCP server. In a host that supports
// MCP server definition providers, installing this extension is enough for the
// editor's agent mode to discover and launch `jstk mcp` with no configuration.
//
// The definition launches the *published* CLI (`npx json-schema-toolkit@<v> mcp`)
// rather than a bundled copy: the CLI bundle is ~1.4 MB against a 1.5 MB .vsix
// budget (S03), and the two artifacts release independently.
//
// The API landed after this extension's engine floor, so `@types/vscode` does
// not declare it; everything below is feature-detected and typed locally, and a
// host without the API sees no change in behaviour.

import * as vscode from 'vscode';

/** Id shared with `contributes.mcpServerDefinitionProviders` in the manifest. */
export const MCP_PROVIDER_ID = 'jsonschema.mcp';
export const MCP_SERVER_LABEL = 'JSON Schema Toolkit';
export const MCP_PACKAGE = 'json-schema-toolkit';
/**
 * F33-FR-17 — the exact CLI version the definition launches. `npx -y` installs
 * and runs without asking, so an unpinned name would run whatever is published
 * under it next. Must equal `cli/package.json`'s version (a unit test checks);
 * release-please bumps both with every release (S21-SR-08), through the
 * release-please version marker at the end of the line below.
 */
export const MCP_PACKAGE_VERSION = '0.24.0'; // x-release-please-version

/** Minimal local typing of the post-1.101 API surface this file touches. */
interface McpStdioServerDefinitionCtor {
  new (
    label: string,
    command: string,
    args?: string[],
    env?: Record<string, string | number | null>,
    version?: string,
  ): object;
}
interface McpCapableLm {
  registerMcpServerDefinitionProvider?(
    id: string,
    provider: { provideMcpServerDefinitions(): object[]; onDidChangeMcpServerDefinitions?: vscode.Event<void> },
  ): vscode.Disposable;
}

/**
 * The stdio definition: `npx -y json-schema-toolkit@<pinned> mcp`, with one
 * `--root` per workspace folder (F33-FR-15/20), so the server's tools may read
 * any folder of the workspace and nothing else. With no folder open the server
 * is confined to its working directory.
 */
export function serverDefinitionSpec(
  version: string,
  roots: readonly string[] = [],
): { label: string; command: string; args: string[]; version: string } {
  const rootArgs = roots.flatMap((root) => ['--root', root]);
  return { label: MCP_SERVER_LABEL, command: 'npx', args: ['-y', `${MCP_PACKAGE}@${MCP_PACKAGE_VERSION}`, 'mcp', ...rootArgs], version };
}

/**
 * Register the provider when the host supports it. Returns whether it did, so
 * callers (and tests) can tell a capable host from a legacy one.
 */
export function registerMcpServerDefinition(context: vscode.ExtensionContext): boolean {
  const lm = (vscode as unknown as { lm?: McpCapableLm }).lm;
  const Definition = (vscode as unknown as { McpStdioServerDefinition?: McpStdioServerDefinitionCtor })
    .McpStdioServerDefinition;
  if (!lm?.registerMcpServerDefinitionProvider || !Definition) { return false; }

  const version = context.extension?.packageJSON?.version ?? '0.0.0';
  // A folder added or removed changes the roots: the host asks again (F33-FR-15).
  const changed = new vscode.EventEmitter<void>();
  context.subscriptions.push(
    changed,
    vscode.workspace.onDidChangeWorkspaceFolders(() => changed.fire()),
    lm.registerMcpServerDefinitionProvider(MCP_PROVIDER_ID, {
      onDidChangeMcpServerDefinitions: changed.event,
      provideMcpServerDefinitions: () => {
        const roots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
        const spec = serverDefinitionSpec(version, roots);
        const definition = new Definition(spec.label, spec.command, spec.args, undefined, spec.version);
        // Tools resolve relative file arguments against the server's working
        // directory; left unset it is the editor's own, not the workspace.
        const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
        if (folder) { (definition as { cwd?: vscode.Uri }).cwd = folder; }
        return [definition];
      },
    }),
  );
  return true;
}
