# F27 — Standalone Command-Line Interface

## Overview

Every non-preview capability of this project — validation, linting, diff,
bundling, migration — already lives in **pure, `vscode`-free modules** (a
deliberate architecture principle; see the constitution's Article III and the
`*-NFR` "pure module" requirements throughout `specs/`). Those modules only
have a VS Code *front end* today. This spec adds a second, equally thin front
end: a **standalone CLI** that reuses the exact same core so the tools work in
CI, pre-commit hooks, and any editor-less workflow — without VS Code, and
without duplicating a single line of logic.

The CLI ships as its own npm package so a consumer can `npx` it or install it
globally, independent of the extension. This directly serves the project's
**agnosticity principle**: the value lives in tool-neutral, reusable modules,
and the extension is just one of several possible front ends.

The existing `schema:compat` script (F26) is the proof of concept — a headless
CLI over `schemaDiff` + `schemaCompat`. F27 generalises that pattern into a
first-class, multi-command binary.

## User Stories

- As a platform engineer, I want to validate data files and lint schemas in CI
  without installing VS Code, reusing the same engine my team uses in the editor.
- As a schema author, I want `npx <cli> diff old.json new.json --check` to fail
  a pull request on a breaking change, from any CI provider.
- As a build-tooling author, I want machine-readable (`--json`) output so I can
  wire these checks into my own pipeline.
- As a maintainer, I want the CLI to reuse the extension's pure core so a fix in
  one place fixes both, with no divergence.

## Functional Requirements

### Packaging & invocation

- **F27-FR-01** The CLI MUST be a standalone, publishable npm package with a
  `bin` entry, runnable without VS Code. It MUST NOT re-implement any core
  logic: every subcommand MUST call the same pure modules the extension uses.
- **F27-FR-02** Invoked with no subcommand, `--help`, or `-h`, the CLI MUST
  print usage listing every subcommand and exit `0`. `--version` MUST print the
  CLI package version and exit `0`.
- **F27-FR-03** An unknown subcommand MUST print an error naming it plus the
  usage summary, and exit with the usage-error code (`64`).

### Subcommands

- **F27-FR-04** `validate <data-file> --schema <schema>` MUST accept the schema
  as a path or an `http(s)` URL, MUST parse the
  data file by its extension (JSON/JSONC/JSONL/YAML/TOML, reusing F03/F20's
  `parseDataText`), validate it against the schema with the draft-aware Ajv
  pipeline (F03), print each violation with its 1-based line when locatable, and
  exit `0` when valid or `1` when there is at least one violation.
- **F27-FR-05** `lint <schema-file>` MUST run the F17 schema-quality rules and
  print each finding with its rule id and 1-based line. It MUST exit `1` when
  any finding is at `warning` severity, else `0` (so lint can gate CI without
  failing on advisory hints).
- **F27-FR-06** `diff <old-schema> <new-schema>` MUST print the F15 grouped
  change report. With `--check` it MUST additionally compute the F26
  compatibility verdict and adopt F26's exit codes (`0` compatible, `1`
  breaking, `2` strict-mode "unknown"); `--strict` MUST apply F26 strict mode.
- **F27-FR-07** `bundle <schema-file>` MUST produce a single self-contained
  schema (F14) by resolving external `$ref`s, and print it to stdout. Local
  (relative/absolute path) refs MUST be resolved from the filesystem; remote
  (`http(s)`) refs MUST be fetched. `--dereference` MUST inline refs (F14's
  dereference mode) instead of collecting them under `$defs`.
- **F27-FR-08** `migrate <schema-file> --to <2020-12|2019-09|draft-07>` MUST
  transform the schema to the target draft (F22) and print the migrated schema,
  reporting the list of changes to stderr (so stdout stays a clean schema).

### Subcommands over the remaining non-interactive core

These extend the CLI toward parity with the extension's editor-free features.
Each MUST reuse the same pure module the extension uses (F27-FR-01); none may
re-implement the logic.

- **F27-FR-11** `infer <data-file> [--to <2020-12|2019-09|draft-07>]` MUST infer
  a JSON Schema from a data file (F06, `genson-js`), declaring the target
  draft's meta-schema (F22's `META_SCHEMA` map), and print it to stdout.
  `--to` defaults to `2020-12` (the latest draft); an unrecognised value is a
  usage error (`64`). The data file MUST be parsed by its extension
  (JSON/JSONC/JSONL/YAML/TOML); a JSONL file infers over the array of its
  records.
- **F27-FR-12** `sample <schema-file>` MUST generate a valid sample instance
  from a schema (F16) and print it to stdout, resolving same-document `$ref`s.
  When the schema is unsatisfiable or will not compile it MUST report the
  failing keyword(s) and exit with the data-error code (`65`), never emitting an
  invalid document.
- **F27-FR-13** `types <schema-file> [--lang <id>]` MUST generate typed source
  from a schema (F18), bundling external `$ref`s first (F14) so the generator
  runs on a self-contained document. `--lang` selects a target from F18's
  supported set (default `typescript`); an unknown target is a usage error
  (`64`). The generated code MUST be printed to stdout.
- **F27-FR-14** `coverage <data-file...> --schema <schema>` MUST report which
  of a schema's declared properties the data exercises (F23) and print the
  coverage report. It MUST accept one or more data files as positional
  arguments (any supported format, including JSONL) and union coverage across
  every record of every file, matching JSONL's existing per-file record
  union.
- **F27-FR-15** `validate <dir> --workspace` MUST scan a directory for supported
  data files, validate each file that carries an inline `$schema` binding in
  any F10 form (the `$schema` key, or YAML's `# yaml-language-server: $schema=`
  comment) against that schema (F03/F20), and print the F20 grouped Markdown report. It
  MUST exit `1` when any file has a validation or binding error, else `0`. Files
  whose `$schema` is a meta-schema (i.e. schema files, F20-FR-02) MUST NOT be
  treated as data bindings.
- **F27-FR-16** `graph <schema-file> [--svg]` MUST print the schema's `$ref`
  dependency graph (F24): an adjacency list by default, or the SVG rendering
  with `--svg`. External and unresolved refs MUST be shown without fetching.
- **F27-FR-17** The CLI MUST expose `jstk test <suite...>`, running the schema
  test suites of F29 and exiting `0` when all cases pass, `1` on a failing
  case, and `65` on a malformed suite.
- **F27-FR-18** The CLI MUST expose `jstk mcp`, serving the tool surface of F33
  over stdio as newline-delimited JSON-RPC 2.0. In this mode stdout MUST carry
  protocol traffic only; all diagnostics MUST go to stderr.


### Output & exit codes

- **F27-FR-09** Every subcommand MUST accept `--json`, emitting a
  machine-readable object (result payload + `exitCode`) on stdout instead of the
  human report, for pipeline consumption.
- **F27-FR-10** Exit codes MUST be consistent across subcommands: `0` success /
  clean, `1` a finding or failed check, `2` reserved for `diff --check --strict`
  "unknown", `64` a usage error (bad arguments), `65` a data error (a file that
  cannot be read or parsed). A data or usage error MUST print to stderr and MUST
  NOT be confused with a clean/finding exit.
- **F27-FR-19** Each subcommand MUST accept only its own options (plus
  `--json`): an option it does not take, or an unknown single-dash flag, MUST
  print an error naming it plus the usage summary and exit `64`, never be
  ignored — a mistyped `--strict` would otherwise make a CI gate lenient
  without a word. `-h` / `--help` after a subcommand MUST print the usage
  summary and exit `0`; `--` ends option parsing.
- **F27-FR-20** Every remote fetch MUST time out (default 30 s, overridable with
  the `JSTK_FETCH_TIMEOUT_MS` environment variable) with an error naming the
  URL, so a silent host cannot hang a CI job or the MCP server.

### CI integration

- **F27-FR-21** `validate --schema` and `lint` MUST accept several file
  arguments and glob patterns (`*`, `**`, `?`, `{a,b}`), expanded by the CLI
  itself over the directory walk every front end shares (F27-FR-15), so a
  quoted pattern behaves the same on every platform. They MUST report each
  file, then one summary, and exit with the most severe outcome across files.
  A pattern that matches no file MUST be a usage error (`64`). The walk MUST
  list a symbolic link to a file as a file, as a shell glob would, and MUST
  NOT follow a link to a directory, so a link cannot loop the scan.
- **F27-FR-22** `validate`, `lint`, `diff --check` and `test` MUST accept
  `--format <text|json|github|sarif|junit>`: `text` is the current report;
  `json` is the F27-FR-09 payload, with `--json` kept as its alias; `github`
  writes one workflow command per finding (`::error file=…,line=…::message`,
  or `::warning`); `sarif` writes a SARIF 2.1.0 log with one result per
  finding; `junit` writes a JUnit XML report with one test case per file, or
  per suite case for `test`. The exit code MUST NOT depend on the format.
- **F27-FR-23** The repository MUST publish a `.pre-commit-hooks.yaml`
  exposing `jstk-validate` and `jstk-lint` hooks for the pre-commit framework,
  each running the published CLI package on the staged files.
- **F27-FR-25** The F27-FR-23 hooks MUST install through pre-commit's own
  Node provisioning (`language: node`), so a user needs neither Node nor npx
  on `PATH`. Installing the hook repository MUST install only the CLI and its
  dependencies, no native build. The CLI version the hooks run MUST stay
  pinned by release-please, and `npm run verify`, the bootstrap step,
  packaging and CI MUST keep working on the resulting layout.

### Graph

- **F27-FR-24** `jstk graph` MUST accept `--follow`, reading the local files
  the schema references and including their references, with F24's cycle
  handling. Remote documents MUST NOT be fetched for it.

## Non-Functional Requirements

- **F27-NFR-01** The CLI MUST NOT import the `vscode` module, directly or
  transitively — it depends only on the pure core (agnosticity: the CLI must
  build and run with no editor present). Enforced by a unit test that walks
  the import graph from the executable entry point, and again by the bundle
  build (a `vscode` import would fail to resolve outside the extension host).
- **F27-NFR-02** The CLI's argument parsing, command routing, and report
  formatting MUST live in a pure, `vscode`-free, I/O-injected module
  (`runCli(argv, io)` returning `{ stdout, stderr, code }`) with ≥ 80 %
  unit-test coverage (Article V). Only the thin executable entry point that
  wires real stdio/filesystem/`fetch` and calls `process.exit` may be
  I/O-bound, and it is the CLI's sole coverage-excluded file.
- **F27-NFR-03** The published CLI package MUST be self-contained: its bundle
  MUST inline the core modules it uses so the package has no runtime dependency
  on the extension's build output (`out/` or `dist/extension.js`).
- **F27-NFR-04** The command line MUST be a front end and nothing more.
  `src/cli/` holds only what is specific to it — argument parsing, usage text,
  routing, the executable entry point and the MCP stdio protocol — and no
  module outside `src/cli/` may import from it. Every operation a subcommand
  performs MUST live in a headless toolkit layer (`src/toolkit/`) that takes a
  **typed request** and injected I/O and returns `{ stdout, stderr, code }`,
  knowing nothing of argv, usage text, the agent tool table (which sits
  beside the operations in `src/toolkit/agentTools.ts` and calls them), or
  `vscode`. Any
  other front end (the editor's language-model tools, the MCP server — F33)
  MUST call that layer directly rather than going through the command line, so
  the dependency runs front end → toolkit → engines and never between front
  ends. Enforced by a unit test over the source import graph.
- **F27-NFR-05** The source tree MUST say which layer a module belongs to by
  its directory, so a dependency in the wrong direction is visible in the
  import path itself: `src/core/` holds the `vscode`-free engines (pure
  functions over schemas and text); `src/webview/` the `vscode`-free HTML and
  markup the panels render; `src/toolkit/` the headless operations and the
  agent tool table (F27-NFR-04, F33); `src/cli/` the command line; and
  `src/editor/` everything that runs only inside VS Code, with
  `src/extension.ts` as its composition root. Dependencies MUST run toward
  `src/core/` only: `src/core/` imports nothing from any other layer;
  `src/webview/` only from `src/core/`; `src/toolkit/` only from
  `src/core/`; `src/cli/` only from `src/toolkit/` and `src/core/`; and no
  module outside `src/editor/` and `src/extension.ts` may import `src/editor/`
  or `vscode`. Enforced by a unit test over the source import graph.

## Acceptance Criteria

1. `node cli/dist/cli.js --help` lists validate, lint, diff, bundle, migrate and
   exits `0`.
2. `validate` against a schema the data violates exits `1` and prints the
   offending path with a line number; against valid data it exits `0`.
3. `diff a.json b.json --check` exits `1` when `b` drops a required-less type or
   otherwise breaks compatibility, matching the extension's verdict.
4. `bundle` on a schema with a relative `$ref` prints one document with the ref
   resolved; running it needs no VS Code.
5. `migrate old.json --to 2020-12` prints a draft-2020-12 schema on stdout and
   the change list on stderr.

## History

- **2026-12-07** — Added F27-FR-25 (planned, #342): pre-commit hooks that
  need no Node on `PATH`, replacing the interim `language: system` + `npx`.
- **2026-12-06** — Amended F27-FR-21 before release: the shared walk lists a
  symbolic link to a file (a glob used to skip it silently) and still never
  follows a link to a directory.
- **2026-12-05** — Added F27-FR-21/22/23 (planned, #330): several files and
  globs per command, CI-native output formats (GitHub annotations, SARIF,
  JUnit), and pre-commit hooks.
- **2026-12-05** — Added F27-FR-24 (planned, #328): `jstk graph --follow`.
- **2026-12-04** — Added F27-NFR-05. `src/` was one flat directory of 90
  modules, so whether a file could be imported by the CLI was knowable only
  by walking its imports. Modules moved, unchanged, into `core/`, `webview/`,
  `toolkit/` and `editor/` by what they import, and the architecture test now
  checks the direction of every edge between those directories.
- **2026-12-04** — Added F27-NFR-04 and tightened F27-NFR-01's enforcement.
  The extension's language-model tools imported `src/cli/cli.ts` and drove it
  with argv strings, so one front end depended on another and the editor
  bundle carried the argument parser and usage text. The subcommand bodies
  moved to `src/toolkit/` as typed operations; `src/cli/cli.ts` keeps parsing
  and routing only.

- **2026-12-04** — Added F27-FR-19/20; F27-FR-04 accepts a schema URL (`test`
  and `--workspace` already fetched remote schemas, `validate` did not).

- 2026-07-19 — Initial spec: standalone CLI reusing the pure core
  (validate/lint/diff/bundle/migrate), published as its own npm package.
- 2026-07-21 — Added F27-FR-11..16: `infer` (F06), `sample` (F16), `types`
  (F18), `coverage` (F23), `validate --workspace` (F20), and `graph` (F24),
  extending the CLI toward the extension's non-interactive surface.
- 2026-07-25 — F27-FR-11: `infer` gained `--to <draft>` to select the
  declared meta-schema, defaulting to `2020-12` instead of always draft-07.
  F27-FR-14: `coverage` now accepts multiple data files, unioning coverage
  across all of them.
- **2026-09-02** — Added F27-FR-17/18: `jstk test` runs the schema test suites of
  [F29](F29-schema-tests.md), and `jstk mcp` serves the agent tool surface of
  [F33](F33-agent-tools.md) over stdio. The MCP subset is implemented directly
  rather than through an SDK, so the CLI gains no runtime dependency.
