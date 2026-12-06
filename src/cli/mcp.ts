// F33 — Model Context Protocol server over stdio. Pure protocol handling
// (F33-FR-13): a request goes in, a response comes out, and the stdin/stdout
// loop lives in `bin.ts` so the whole surface is unit-testable without spawning
// a process.
//
// The protocol subset MCP needs for a tools-only server is small enough to
// implement directly, which keeps the CLI dependency-free (F33-NFR-02) and its
// supply-chain surface unchanged.

import { AGENT_TOOLS, invokeAgentTool } from '../toolkit/agentTools';
import * as path from 'path';
import type { ToolkitIO } from '../toolkit/io';
import { confineIo, createToolScope } from '../toolkit/confinement';

/** MCP revision this server implements. */
export const PROTOCOL_VERSION = '2024-11-05';

const SERVER_INFO = { name: 'json-schema-toolkit', version: '' } as const;

/** JSON-RPC 2.0 error codes used here (F33-FR-12). */
export const RPC = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  internalError: -32603,
} as const;

interface RpcRequest {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

/** Runs one tool by name; injected so the protocol layer is testable alone. */
export type ToolInvoker = (
  name: string,
  input: Record<string, unknown>,
) => Promise<{ text: string; isError: boolean }>;

function rpcError(id: unknown, code: number, message: string): string {
  return JSON.stringify({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
}

function rpcResult(id: unknown, result: unknown): string {
  return JSON.stringify({ jsonrpc: '2.0', id, result });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Handle one newline-delimited JSON-RPC message (F33-FR-11/12).
 *
 * Returns the response line, or `undefined` for a notification — a message
 * with no `id` carries no response by definition, and answering one would
 * corrupt the stream.
 */
export async function handleMcpMessage(
  line: string,
  invoke: ToolInvoker,
  version = '0.0.0',
): Promise<string | undefined> {
  let message: RpcRequest;
  try {
    message = JSON.parse(line) as RpcRequest;
  } catch {
    return rpcError(null, RPC.parseError, 'Parse error: message is not valid JSON.');
  }
  if (!isRecord(message)) {
    return rpcError(null, RPC.invalidRequest, 'Invalid request: expected a JSON object.');
  }

  const { id, method } = message;
  const isNotification = id === undefined || id === null;

  if (typeof method !== 'string') {
    return isNotification
      ? undefined
      : rpcError(id, RPC.invalidRequest, 'Invalid request: "method" must be a string.');
  }
  // Notifications (`notifications/initialized`, cancellations, …) are accepted
  // and acknowledged by silence.
  if (isNotification) { return undefined; }

  switch (method) {
    case 'initialize':
      return rpcResult(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { ...SERVER_INFO, version },
      });

    case 'ping':
      return rpcResult(id, {});

    case 'tools/list':
      return rpcResult(id, {
        tools: AGENT_TOOLS.map(tool => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
        })),
      });

    case 'tools/call': {
      const params = isRecord(message.params) ? message.params : {};
      const name = params.name;
      if (typeof name !== 'string') {
        return rpcError(id, RPC.invalidRequest, 'tools/call requires a string "name".');
      }
      const args = isRecord(params.arguments) ? params.arguments : {};
      try {
        const result = await invoke(name, args);
        // A tool failure is a *result* with isError, not a protocol error, so
        // the agent can read what went wrong (F33-FR-12).
        return rpcResult(id, {
          content: [{ type: 'text', text: result.text }],
          isError: result.isError,
        });
      } catch (e) {
        return rpcResult(id, {
          content: [{ type: 'text', text: `Tool "${name}" failed: ${(e as Error).message}` }],
          isError: true,
        });
      }
    }

    default:
      return rpcError(id, RPC.methodNotFound, `Method not found: ${method}`);
  }
}

/** How `jstk mcp` was started (F33-FR-20/21). */
export interface McpOptions {
  /** Absolute directories file arguments must stay inside; the first is the
   *  directory relative arguments resolve against. Default: the working directory. */
  roots?: string[];
  /** `--no-network`: fetch nothing — no schema URL, no remote `$ref`. Default: fetch. */
  noNetwork?: boolean;
  /** Resolves symlinks; injected for tests. */
  realpath?: (p: string) => string;
}

/**
 * Parse `jstk mcp`'s own options: a repeatable `--root <dir>` (or
 * `--root=<dir>`, relative to `cwd`) and `--no-network`. Anything else is
 * an error, since a mistyped option would silently widen or narrow the server.
 */
export function parseMcpArgs(argv: string[], cwd: string): McpOptions | { error: string } {
  const roots: string[] = [];
  let noNetwork = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--no-network') { noNetwork = true; continue; }
    const value = arg === '--root' ? argv[++i] : arg.startsWith('--root=') ? arg.slice('--root='.length) : undefined;
    if (value === undefined && arg !== '--root') { return { error: `Unknown option for mcp: ${arg}` }; }
    // `--root --no-network` must not silently confine to a directory named
    // "--no-network" and leave the network on.
    if (!value || (arg === '--root' && value.startsWith('--'))) { return { error: '--root requires a directory.' }; }
    roots.push(path.resolve(cwd, value));
  }
  return { roots: roots.length ? roots : [cwd], noNetwork };
}

/**
 * Bind the tool set to the server's I/O. Every tool runs the toolkit operation
 * its `jstk` subcommand does, so it answers exactly as the command line would —
 * confined to the server's roots, compared as real paths, and without network
 * access when started with `--no-network` (F33-FR-20/21).
 */
export function createInvoker(io: ToolkitIO, opts: McpOptions = {}): ToolInvoker {
  const roots = opts.roots?.length ? opts.roots : [io.cwd];
  const scope = createToolScope(roots, roots.length === 1 ? `the server's root (${roots[0]})` : "every one of the server's roots", opts.realpath);
  // F33-FR-20 — a relative argument resolves against the working directory
  // when it lies inside a root, as it would on the command line; otherwise
  // against the first root.
  const cwd = scope.admits(io.cwd) ? io.cwd : roots[0];
  const confined = confineIo({ ...io, cwd }, scope, {
    allowNetwork: opts.noNetwork !== true,
    networkRefusal: 'network access is off (jstk mcp --no-network): cache the schema locally, or start the server without --no-network',
  });
  return (name, input) => invokeAgentTool(name, input, confined, scope);
}

/**
 * Split a growing stdin buffer into complete lines, returning the lines and the
 * unterminated remainder. Kept here (rather than in the binary) so the framing
 * is covered by tests along with the rest of the protocol.
 */
export function takeLines(buffer: string): { lines: string[]; rest: string } {
  const parts = buffer.split('\n');
  const rest = parts.pop() ?? '';
  return { lines: parts.map(l => l.trim()).filter(l => l !== ''), rest };
}
