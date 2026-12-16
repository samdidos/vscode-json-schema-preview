# F33 — Agent Tools (Language Model Tools & MCP Server)

## Overview

F32 points a model *at* this project's engines to draft things. This spec points
the relationship the other way: it exposes the project's **deterministic**
capabilities — validate, lint, diff with a compatibility verdict, bundle, infer,
sample, coverage, test — as tools an AI agent can call, so an agent working in a
repository gets ground truth instead of guessing.

That matters because the questions agents get wrong about schemas are exactly
the ones this project already answers correctly. "Is this schema change
breaking?" has a rule-based answer (F26) that a model asked to eyeball a diff
will get wrong on `required` and numeric bounds. "Does this document satisfy
that schema?" has an Ajv answer. Handing over the answer rather than the
opinion is the whole value.

Two surfaces, one definition. Inside VS Code, the capabilities are registered as
**language model tools**, so any agent in the editor can invoke them. Outside,
the CLI (F27) gains an **MCP server** over stdio, so any MCP-speaking agent —
Claude Code, an IDE, a CI bot — gets the same set. Both are generated from a
single descriptor table, so the two surfaces cannot drift apart, and both
delegate to the same modules the extension's own commands use, so no logic is
re-implemented.

MCP is chosen for the same reason SHA-pinned actions and Conventional Commits
were: it is an open standard, so the tool surface is not tied to the agent that
consumes it.

## User Stories

- As someone using an AI agent in my editor, I want it to *check* whether my
  schema change is breaking rather than assert it, so I can trust the answer.
- As an agent author, I want a schema toolchain over MCP so my agent can
  validate and lint without shelling out and parsing human-readable output.
- As a maintainer, I want one definition of the tool surface, so adding a
  capability lights up both agent surfaces at once.

## Functional Requirements

### Shared descriptor table

- **F33-FR-01** The tool surface MUST be defined once, as a pure table of
  descriptors carrying each tool's name, human description, JSON Schema for its
  input, and its handler. Both surfaces MUST be generated from it.
- **F33-FR-02** Every handler MUST delegate to the same module the corresponding
  command and CLI subcommand use — the headless toolkit operation of
  F27-NFR-04. A handler MUST NOT contain schema logic of its own, so an agent
  and a user cannot get different answers.
- **F33-FR-03** The initial set MUST cover `validate`, `lint`, `diff` (including
  the compatibility verdict), `bundle`, `infer`, `sample`, `coverage` and `test`.
- **F33-FR-04** Every handler MUST be total: invalid input, unparsable
  documents, and internal failures MUST return a structured error result naming
  the problem, never throw and never crash the host.
- **F33-FR-05** Results MUST be text a model can read directly — the same
  human-readable reports the CLI emits — with the machine-readable payload
  available where the tool's answer is structured (a verdict, a pass/fail
  count), so an agent need not parse prose to branch on an outcome.
- **F33-FR-06** File access MUST go through an injected reader, so the tool core
  performs no I/O itself and is unit-testable on in-memory documents.

- **F33-FR-19** Tool input MUST reach its operation as typed values, never as
  command-line text that is parsed again. A value is only ever a value: a file
  argument that looks like an option (`--workspace`, `--strict`, `--schema=…`)
  MUST be treated as a file name, and MUST NOT change which operation runs or
  how. An input value outside what the operation accepts (an unknown `draft`)
  MUST be reported as an input error naming the field (F33-FR-04).

### Language model tools (VS Code)

- **F33-FR-07** The extension MUST contribute the descriptor table as
  `languageModelTools` in its manifest and register a handler for each, so
  editor agents can discover and invoke them.
- **F33-FR-08** A tool invocation MUST resolve file arguments against the
  workspace and MUST refuse to read outside it. In an untrusted workspace
  (S02), tools MUST behave as the equivalent command does, including serving
  remote schemas from the local cache only.
- **F33-FR-09** Tools MUST NOT make network requests of their own; a remote
  `$ref` MUST resolve through the existing cache/credential path (F07/F08) or be
  reported as unresolved.

### MCP server (CLI)

- **F33-FR-10** The CLI MUST expose `jstk mcp`, speaking the Model Context
  Protocol over stdio as newline-delimited JSON-RPC 2.0.
- **F33-FR-11** The server MUST implement `initialize` (advertising the protocol
  version and a `tools` capability), `tools/list` (the descriptor table), and
  `tools/call` (dispatch to a handler), and MUST accept the `notifications/*`
  messages a client sends without responding to them, since notifications carry
  no `id`.
- **F33-FR-12** A call to an unknown method MUST return JSON-RPC error
  `-32601`; a malformed request MUST return `-32700`/`-32600` as appropriate. A
  handler failure MUST be returned as a tool result with `isError: true`, not as
  a protocol error, so the agent can read what went wrong.
- **F33-FR-13** The message handler MUST be pure — request in, response out —
  with the stdio loop confined to the CLI's existing thin binary layer, so the
  entire protocol surface is unit-testable without spawning a process.
- **F33-FR-14** The server MUST write nothing but JSON-RPC to stdout (diagnostics
  go to stderr), since stray output corrupts the protocol stream.

### Distribution

- **F33-FR-15** The extension MUST contribute an **MCP server definition
  provider** so that, in a host supporting it, installing the extension from
  the Marketplace is enough for the editor's agent mode to discover and start
  the `jstk mcp` server with no manual configuration. The definition MUST
  launch the published CLI package (`npx json-schema-toolkit mcp`) rather than
  bundle the CLI into the extension, so the .vsix stays within its size budget
  (S03) and the two ship independently. The definition MUST start the server
  in the first workspace folder when one is open, so relative file arguments
  resolve against the workspace as F33-FR-08 does for the editor's own tools,
  and MUST pass every workspace folder as a `--root` (F33-FR-20), so the
  server's tools may read any folder of the workspace and nothing outside it;
  when a folder is added or removed, the provider MUST signal that its
  definitions changed.
  Registration MUST be feature-detected:
  on a host without the API the extension MUST behave exactly as before.
- **F33-FR-16** The CLI package MUST carry the metadata the open MCP Registry
  expects — a `server.json` describing the stdio server and the `mcpName`
  field linking the npm package to it — so the same server can be published to
  the registry and discovered by clients outside VS Code. `server.json` MUST
  declare, and validate against, the registry's **current** `server.schema.json`
  (a copy vendored in the repository, so the check runs offline); a unit test
  MUST validate it, so a field the registry renames or a limit it imposes (such
  as the 100-character `description`) fails locally, not at publish time.
  Publishing itself is a release step (F33-FR-18), documented on the docs site.
- **F33-FR-17** The F33-FR-15 definition MUST name an **exact** CLI version
  (`npx -y json-schema-toolkit@<version> mcp`), equal to `cli/package.json`'s
  `version`, never a bare package name or a range. `-y` makes npx install and
  run without a prompt, so an unpinned name runs whatever is published under it
  next — including a release by someone else if the name is not yet claimed, or
  a compromised later release. A unit test MUST fail when the pinned version and
  the CLI package version differ, so a CLI release cannot forget the bump.
- **F33-FR-18** A CLI release MUST be publishable to the MCP Registry by its
  own workflow, `publish-mcp-registry.yml`, once the maintainer has approved
  the staged npm version (S21-SR-06): the registry only accepts a version npm
  serves, and a staged version is not served until approved. `publish.yml`
  MUST call it with the release's version after its `publish` job succeeds,
  and only then, since that job stops unless the CLI version is live on npm
  (S21-SR-10); a registry failure MUST NOT hold back the extension release.
  The workflow MUST also remain runnable by hand with a version, to catch up
  or list a version again. The workflow MUST validate the version input and check out the
  `cli-v<version>` tag `publish-cli.yml` creates when it stages that version
  (S21-SR-08). Before touching the registry it MUST check that `server.json`
  there carries that version and that the version is live on npm with the
  expected `mcpName`, and otherwise fail with a message telling the maintainer
  to approve the staged version and run it again. `publish-cli.yml` MUST say,
  in its staging summary, that the listing follows the extension's release
  and how to run it by hand. The workflow
  MUST use the official `mcp-publisher` from the `modelcontextprotocol/registry`
  GitHub releases, pinned to an exact release and with its Sigstore signature
  verified (cosign, against that release's workflow identity) before it runs.
  It MUST NOT run a publisher through `npx` or any package-registry name, which
  a third party can own. It MUST authenticate with GitHub OIDC
  (`login github-oidc`), so no registry credential is stored, MUST hold only
  `contents: read` and `id-token: write`, and MUST NOT run in the `npm`
  environment, so its OIDC token cannot satisfy the npm trusted publisher
  (S21-SR-07).

### MCP server confinement

- **F33-FR-20** `jstk mcp` MUST confine every file argument to its roots —
  its working directory, or each directory named by a repeatable
  `--root <dir>` option — and MUST refuse, as a tool error naming the
  argument, any path that resolves outside every root. A relative argument
  MUST resolve against the working directory when that lies inside a root,
  as it would on the command line, and against the first root otherwise. The check MUST compare
  real paths, with symlinks resolved, so a link inside a root cannot reach a
  file outside it.
- **F33-FR-21** `jstk mcp` MUST accept a `--no-network` option and, when
  started with it, MUST NOT make network requests: a schema URL MUST be a
  tool error and a remote `$ref` MUST be reported as unresolved, as the
  editor's tools do (F33-FR-09). Without it the server fetches schema URLs and
  remote `$ref`s as `jstk validate` does, so existing setups keep working; the
  documentation MUST say what the option blocks and when to use it.
- **F33-FR-22** The editor's language-model tools MUST accept files in any
  folder of a multi-root workspace, resolving a relative argument against the
  first folder, and MUST compare real paths, so a symlink inside a workspace
  folder that points outside the workspace is refused (F33-FR-08).

## Non-Functional Requirements

- **F33-NFR-01** The descriptor table, every handler, and the MCP message
  handler MUST be pure, `vscode`-free modules with ≥ 80 % coverage (Article V).
  Only the VS Code registration and the stdio loop are excluded.
- **F33-NFR-02** The MCP server MUST add no runtime dependency: the protocol
  subset above is small enough to implement directly, which also keeps the CLI's
  install weight and supply-chain surface unchanged.
- **F33-NFR-03** Tools MUST be read-only with respect to the user's files. No
  tool may write, move, or delete anything; an agent that wants to apply a
  result does so through its own editing surface, which the user reviews.

## Out of Scope

- MCP resources, prompts, sampling, and roots — tools only, for now.
- A network transport (HTTP/SSE) for the MCP server. Stdio is what agents launch
  locally, and it needs no authentication story.
- Write-capable tools (apply a refactoring, fix a document). Read-only keeps the
  consent model simple; F30's refactorings remain user-driven.
- Bundling an agent, a model, or a vendor's client with the extension (S20-SR-06).

The first three are tracked in [#252](https://github.com/samdidos/vscode-json-schema-preview/issues/252).

## Acceptance Criteria

1. `tools/list` returns the same tool names the extension contributes, proven by
   a test asserting the manifest and the table agree.
2. `tools/call` for `diff` on a schema pair that adds a `required` name returns
   a NOT backward-compatible verdict, matching `jstk diff --check`'s exit code.
3. An unknown method returns JSON-RPC `-32601`; a handler that throws returns a
   result with `isError: true`.
4. A notification (no `id`) produces no response.
5. Every tool handler returns a structured error rather than throwing when given
   a document that does not parse.

## Relation to Existing Specs

- **F27 (CLI)** hosts the MCP server and shares every engine the tools call.
- **F03/F15/F17/F26/F14/F06/F16/F23/F29** are the engines exposed; this spec
  adds no schema logic of its own (F33-FR-02).
- **F32 (AI authoring)** is the mirror: a model drafting *for* the user, versus
  agents calling *into* the deterministic engines here.
- **S20 (AI assistance safety)** — tools are read-only (F33-NFR-03) and
  invoked through the host's own consent flow, satisfying S20-SR-02.
- **S15 (cross-platform tooling)** — the server is Node-only, no shell.

## History

- **2026-12-16** — Amended F33-FR-18: `publish.yml` lists each release in the
  MCP Registry after its `publish` job succeeds. The manual run was the only
  path and was done once, so the registry still offered 0.22.0 while npm
  served 0.26.0. The `publish` job already refuses to start until the CLI
  version is live on npm, so the listing waits for the maintainer's approval
  without a hook or a poll.

- **2026-12-06** — Amended F33-FR-20 before release: a relative argument
  resolved against the first `--root`, so `jstk mcp --root ./schemas --root
  ./config` run from the repository read `config/a.json` as
  `schemas/config/a.json`. It now resolves against the working directory
  when that is inside a root.

- **2026-12-06** — Amended F33-FR-15: the definition passes every workspace
  folder as `--root` and is provided again when the folders change. Without
  it the server was confined to whatever directory the host started it in,
  which in a multi-root workspace left out every folder but the first.
- **2026-12-06** — Amended F33-FR-21 before release: network access stays on
  by default, and `--no-network` turns it off (it was opt-in through
  `--allow-network`), so upgrading does not break a setup that relies on
  remote schemas.

- **2026-12-05** — Added F33-FR-20/21/22 (planned, #323): the MCP server gets
  the confinement the editor's tools already have (F33-FR-08/09), and both
  compare real paths. Found in the 0.24.0 pre-release review: a tool argument
  could read any file and fetch any URL through `jstk mcp`.
- **2026-12-04** — Added F33-FR-19 and pointed F33-FR-02 at the toolkit layer
  (F27-NFR-04). Each handler used to build the argv of its `jstk` subcommand
  and run the CLI's parser on it, so model-supplied input was re-read as
  command-line syntax: `dataFile: "--workspace"` turned `jsonschema_validate`
  into a scan of the whole directory. Handlers now call the typed operation.

- **2026-09-02** — Initial specification.

- **2026-09-02** — Added F33-FR-15/16: the Marketplace route (an MCP server
  definition provider launching the published CLI, feature-detected) and the
  open MCP Registry route (`server.json` + `mcpName`). Bundling the CLI into
  the .vsix was rejected: the CLI bundle is ~1.4 MB against a 1.5 MB .vsix
  budget, and the two artifacts release on different cadences.

- **2026-11-23** — Added F33-FR-17: pin the CLI version the MCP server
  definition launches. v0.21.0 shipped `npx -y json-schema-toolkit mcp` while
  that npm name was still unclaimed, so whoever published it first would have
  had their code run by every user who started the server (#286).

- **2026-11-25** — Amended F33-FR-16 (validate `server.json` against the
  registry's current schema) and added F33-FR-18 (publish to the MCP Registry
  by a separate, manually run `publish-mcp-registry.yml`, after the staged
  CLI version is approved) (#297).
  The server had never been listed:
  `server.json` still used the `2025-07-09` snake_case format the registry had
  replaced, its description was over the 100-character limit, and the docs'
  publish command named an npm package that does not exist, while the obvious
  alternative name, `mcp-publisher`, belongs to an unrelated project.
