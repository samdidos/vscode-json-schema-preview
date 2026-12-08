// F33 — the agent tool surface, defined once (F33-FR-01) and consumed by both
// surfaces: the extension's `languageModelTools` contribution and the CLI's
// `jstk mcp` server.
//
// Every tool delegates to the headless toolkit (F33-FR-02) — the same typed
// operation its `jstk` subcommand calls — so an agent and a human get the same
// answer from the same code. There is no second implementation of any schema
// logic here, only input mapping; and because the input is mapped onto a typed
// request rather than a command line, a value is only ever a value: a file
// named `--workspace` cannot turn into an option (F33-FR-19).

import * as toolkit from './commands';
import { TARGET_DRAFTS } from './commands';
import type { ToolkitIO, CommandResult } from './io';
import type { TargetDraft } from '../core/draftMigration';
import * as path from 'path';
import { isRemoteUrl } from '../core/refTargets';
import type { ToolScope } from './confinement';

export interface ToolDescriptor {
  /** Stable tool id, shared by both surfaces. */
  name: string;
  /** What the tool answers, written for a model to choose between tools. */
  description: string;
  /** JSON Schema for the tool's input. */
  inputSchema: Record<string, unknown>;
  /** The input keys that name files (a path, or a list of paths), checked
   *  against the caller's scope before the tool runs (F33-FR-20/22). */
  fileArgs: readonly string[];
  /** Map the input onto its toolkit operation and run it through `io`.
   *  Throws {@link ToolInputError} when required input is missing. */
  run(input: Record<string, unknown>, io: ToolkitIO): CommandResult | Promise<CommandResult>;
}

export interface ToolResult {
  text: string;
  /** True only for a *failure*; a finding (an invalid document, a breaking
   *  change) is an answer, not an error — see {@link isFailureCode}. */
  isError: boolean;
}

const str = (input: Record<string, unknown>, key: string): string | undefined => {
  const value = input[key];
  return typeof value === 'string' && value.trim() ? value : undefined;
};

const strList = (input: Record<string, unknown>, key: string): string[] => {
  const value = input[key];
  if (typeof value === 'string' && value.trim()) { return [value]; }
  if (!Array.isArray(value)) { return []; }
  return value.filter((v): v is string => typeof v === 'string' && v.trim() !== '');
};

const flag = (input: Record<string, unknown>, key: string): boolean => input[key] === true;

const file = (description: string) => ({ type: 'string', description });

/** Thrown by a tool's `run` when its input is missing or invalid; surfaced as a tool error. */
class ToolInputError extends Error {}

function required(value: string | undefined, name: string, tool: string): string {
  if (value === undefined) { throw new ToolInputError(`${tool}: "${name}" is required.`); }
  return value;
}

function requiredList(values: string[], name: string, tool: string): string[] {
  if (!values.length) { throw new ToolInputError(`${tool}: "${name}" must name at least one file.`); }
  return values;
}

/**
 * The tool set (F33-FR-03). Read-only by construction: every operation below
 * reports, `ToolkitIO` has no way to write, and none of them touches the disk
 * otherwise (F33-NFR-03).
 */
export const AGENT_TOOLS: ToolDescriptor[] = [
  {
    name: 'jsonschema_validate',
    fileArgs: ['dataFile', 'schemaFile'],
    description:
      'Validate a JSON, YAML, JSONL or TOML data file against a JSON Schema and return the errors with their line numbers. Use this instead of judging validity by reading the documents.',
    inputSchema: {
      type: 'object',
      properties: {
        dataFile: file('Path to the data file to validate.'),
        schemaFile: file('Path to the JSON Schema to validate against.'),
      },
      required: ['dataFile', 'schemaFile'],
      additionalProperties: false,
    },
    run: (input, io) => toolkit.validate({
      dataFile: required(str(input, 'dataFile'), 'dataFile', 'jsonschema_validate'),
      schema: required(str(input, 'schemaFile'), 'schemaFile', 'jsonschema_validate'),
      json: true,
    }, io),
  },
  {
    name: 'jsonschema_lint',
    fileArgs: ['schemaFile'],
    description:
      'Report schema-quality findings for a JSON Schema file: unknown keywords, missing descriptions, duplicate enum values, examples and defaults that contradict their own subschema.',
    inputSchema: {
      type: 'object',
      properties: { schemaFile: file('Path to the JSON Schema to lint.') },
      required: ['schemaFile'],
      additionalProperties: false,
    },
    run: (input, io) => toolkit.lint({
      schemaFile: required(str(input, 'schemaFile'), 'schemaFile', 'jsonschema_lint'),
      json: true,
    }, io),
  },
  {
    name: 'jsonschema_diff',
    fileArgs: ['oldSchemaFile', 'newSchemaFile'],
    description:
      'Compare two versions of a JSON Schema and return a backward-compatibility verdict plus every classified change. Use this to decide whether a schema change is breaking — do not infer it from the diff text.',
    inputSchema: {
      type: 'object',
      properties: {
        oldSchemaFile: file('Path to the baseline (older) schema.'),
        newSchemaFile: file('Path to the proposed (newer) schema.'),
        strict: {
          type: 'boolean',
          description: 'Also treat changes the classifier cannot prove safe as blocking.',
        },
        deep: {
          type: 'boolean',
          description: 'Resolve external $refs on both sides first, so a change inside a referenced file is classified too.',
        },
      },
      required: ['oldSchemaFile', 'newSchemaFile'],
      additionalProperties: false,
    },
    run: (input, io) => toolkit.diff({
      oldFile: required(str(input, 'oldSchemaFile'), 'oldSchemaFile', 'jsonschema_diff'),
      newFile: required(str(input, 'newSchemaFile'), 'newSchemaFile', 'jsonschema_diff'),
      check: true,
      strict: flag(input, 'strict'),
      deep: flag(input, 'deep'),
      json: true,
    }, io),
  },
  {
    name: 'jsonschema_bundle',
    fileArgs: ['schemaFile'],
    description:
      'Flatten a multi-file schema into one self-contained document, either bundling external refs into $defs or dereferencing them inline.',
    inputSchema: {
      type: 'object',
      properties: {
        schemaFile: file('Path to the root schema.'),
        dereference: {
          type: 'boolean',
          description: 'Inline ref targets instead of collecting them into $defs.',
        },
      },
      required: ['schemaFile'],
      additionalProperties: false,
    },
    run: (input, io) => toolkit.bundle({
      schemaFile: required(str(input, 'schemaFile'), 'schemaFile', 'jsonschema_bundle'),
      dereference: flag(input, 'dereference'),
    }, io),
  },
  {
    name: 'jsonschema_infer',
    fileArgs: ['dataFile'],
    description:
      'Infer a JSON Schema from an existing data file (JSON, JSONC, JSONL, YAML or TOML). Use this to bootstrap a schema from real documents.',
    inputSchema: {
      type: 'object',
      properties: {
        dataFile: file('Path to the data file to infer from.'),
        draft: {
          type: 'string',
          enum: ['2020-12', '2019-09', 'draft-07'],
          description: 'Target draft (default 2020-12).',
        },
      },
      required: ['dataFile'],
      additionalProperties: false,
    },
    run: (input, io) => {
      const dataFile = required(str(input, 'dataFile'), 'dataFile', 'jsonschema_infer');
      const draft = str(input, 'draft');
      if (draft !== undefined && !TARGET_DRAFTS.includes(draft as TargetDraft)) {
        throw new ToolInputError(`jsonschema_infer: "draft" must be one of ${TARGET_DRAFTS.join(', ')}.`);
      }
      return toolkit.infer({ dataFile, target: draft as TargetDraft | undefined }, io);
    },
  },
  {
    name: 'jsonschema_sample',
    fileArgs: ['schemaFile'],
    description:
      'Generate a valid example instance from a JSON Schema, or with invalid: true a test suite of invalid instances that each break exactly one constraint. Every output is checked by the validator before being returned.',
    inputSchema: {
      type: 'object',
      properties: {
        schemaFile: file('Path to the JSON Schema.'),
        invalid: { type: 'boolean', description: 'Generate invalid (negative) cases instead of one valid sample.' },
      },
      required: ['schemaFile'],
      additionalProperties: false,
    },
    run: (input, io) => toolkit.sample({
      schemaFile: required(str(input, 'schemaFile'), 'schemaFile', 'jsonschema_sample'),
      invalid: flag(input, 'invalid'),
    }, io),
  },
  {
    name: 'jsonschema_coverage',
    fileArgs: ['dataFiles', 'schemaFile'],
    description:
      'Report which properties a schema declares that the given data files never exercise — the unused-in-data surface of a contract.',
    inputSchema: {
      type: 'object',
      properties: {
        dataFiles: {
          type: 'array',
          items: { type: 'string' },
          description: 'One or more data files to measure coverage from.',
        },
        schemaFile: file('Path to the JSON Schema.'),
      },
      required: ['dataFiles', 'schemaFile'],
      additionalProperties: false,
    },
    run: (input, io) => toolkit.coverage({
      dataFiles: requiredList(strList(input, 'dataFiles'), 'dataFiles', 'jsonschema_coverage'),
      schema: required(str(input, 'schemaFile'), 'schemaFile', 'jsonschema_coverage'),
      json: true,
    }, io),
  },
  {
    name: 'jsonschema_test',
    fileArgs: ['suiteFiles'],
    description:
      'Run declarative schema test suites (*.schema.test.json), which pin the documents a schema must accept and must reject. Use this to check a schema change against its contract.',
    inputSchema: {
      type: 'object',
      properties: {
        suiteFiles: {
          type: 'array',
          items: { type: 'string' },
          description: 'One or more *.schema.test.json suite files.',
        },
      },
      required: ['suiteFiles'],
      additionalProperties: false,
    },
    run: (input, io) => toolkit.test({
      suiteFiles: requiredList(strList(input, 'suiteFiles'), 'suiteFiles', 'jsonschema_test'),
      json: true,
    }, io),
  },
];

export function findTool(name: string): ToolDescriptor | undefined {
  return AGENT_TOOLS.find(tool => tool.name === name);
}

/**
 * Whether an outcome code represents a *failure* rather than an answer
 * (F33-FR-12). `1` means the tool ran and found something — an invalid
 * document, a breaking change, a failing test — which is the answer the agent
 * asked for, not an error.
 */
export function isFailureCode(code: number): boolean {
  return code !== 0 && code !== 1;
}

/** An operation's outcome as a tool answer: its report, or failing that its diagnostics. */
export function toToolResult(result: CommandResult): ToolResult {
  return { text: result.stdout || result.stderr || '(no output)', isError: isFailureCode(result.code) };
}

/**
 * The first file argument `scope` refuses, as a tool error naming it
 * (F33-FR-20/22). A relative argument resolves against `io.cwd`; a URL is not
 * a file — whether it may be fetched is the I/O's decision (F33-FR-21).
 */
function refusedArgument(tool: ToolDescriptor, input: Record<string, unknown>, io: ToolkitIO, scope: ToolScope): string | undefined {
  for (const key of tool.fileArgs) {
    for (const value of strList(input, key)) {
      if (isRemoteUrl(value)) { continue; }
      if (!scope.admits(path.resolve(io.cwd, value))) {
        return `${tool.name}: "${key}" (${value}) resolves outside ${scope.label} and was not read.`;
      }
    }
  }
  return undefined;
}

/**
 * Run one tool through the injected I/O (F33-FR-02/04/06). With a `scope`, a
 * file argument outside it is refused before the tool runs. Never throws.
 */
export async function invokeAgentTool(
  name: string,
  input: Record<string, unknown>,
  io: ToolkitIO,
  scope?: ToolScope,
): Promise<ToolResult> {
  const tool = findTool(name);
  if (!tool) {
    return { text: `Unknown tool "${name}".`, isError: true };
  }
  const refused = scope ? refusedArgument(tool, input ?? {}, io, scope) : undefined;
  if (refused) { return { text: refused, isError: true }; }
  try {
    return toToolResult(await tool.run(input ?? {}, io));
  } catch (e) {
    if (e instanceof ToolInputError) { return { text: e.message, isError: true }; }
    return { text: `${name} failed: ${(e as Error).message}`, isError: true };
  }
}
