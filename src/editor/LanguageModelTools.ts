// F33-FR-07/08/09 — the editor half of the agent tool surface. Registers every
// descriptor from `agentTools` as a VS Code language model tool, so an agent in
// the editor gets the project's deterministic answers instead of guessing.
//
// The handlers run through the same `invokeAgentTool` the MCP server uses
// (F33-FR-02), with a workspace-scoped `ToolkitIO` that refuses to read outside
// the workspace and never touches the network (F33-FR-08/09). Like every other
// front end, this one depends on the shared toolkit, never on the command line
// (F27-NFR-04).

import * as vscode from 'vscode';
import { readFileSync } from 'fs';
import { AGENT_TOOLS, invokeAgentTool } from '../toolkit/agentTools';
import type { ToolkitIO } from '../toolkit/io';
import { walkFiles } from '../toolkit/nodeFs';
import { confineIo, createToolScope, type ToolScope } from '../toolkit/confinement';

/** Every workspace folder; tool file arguments may name a file in any of them (F33-FR-22). */
function workspaceRoots(): string[] {
  return (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
}

/**
 * A `ToolkitIO` scoped to the workspace folders `roots`: a relative argument
 * resolves against the first, reads are confined to all of them as real paths
 * — a symlink inside a folder that points outside the workspace is refused
 * (F33-FR-08/22) — and fetching is refused outright, so a tool cannot make a
 * network request of its own (F33-FR-09). A remote `$ref` therefore reports as
 * unresolved, which is the honest answer rather than a silent fetch.
 */
export function createWorkspaceIo(
  roots: string | readonly string[],
  realpath?: (p: string) => string,
): { io: ToolkitIO; scope: ToolScope } {
  const folders = typeof roots === 'string' ? [roots] : [...roots];
  const scope = createToolScope(folders, 'the workspace', realpath);
  const io = confineIo({
    readFile: (absPath: string) => readFileSync(absPath, 'utf-8'),
    fetchText: async () => { throw new Error('unreachable'); },
    walk: walkFiles,
    cwd: folders[0],
  }, scope, {
    allowNetwork: false,
    networkRefusal: 'Agent tools do not fetch over the network; cache the schema locally first.',
  });
  return { io, scope };
}

export function registerLanguageModelTools(context: vscode.ExtensionContext): void {
  const lm = (vscode as unknown as { lm?: typeof vscode.lm }).lm;
  // Older hosts have no tool API; the CLI's `jstk mcp` still serves the same
  // tools, so this is a soft capability rather than a requirement.
  if (!lm?.registerTool) { return; }

  for (const descriptor of AGENT_TOOLS) {
    context.subscriptions.push(
      lm.registerTool(descriptor.name, {
        invoke: async (options: vscode.LanguageModelToolInvocationOptions<Record<string, unknown>>) => {
          const roots = workspaceRoots();
          if (!roots.length) {
            return new vscode.LanguageModelToolResult([
              new vscode.LanguageModelTextPart('No workspace folder is open, so there are no files to read.'),
            ]);
          }
          const { io, scope } = createWorkspaceIo(roots);
          const result = await invokeAgentTool(descriptor.name, options.input ?? {}, io, scope);
          return new vscode.LanguageModelToolResult([
            new vscode.LanguageModelTextPart(result.text),
          ]);
        },
      }),
    );
  }
}
