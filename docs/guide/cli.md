<!-- spec:F27 start -->
# Command-Line Interface

Every non-preview capability of this project — validation, linting, diff,
bundling, and draft migration — lives in pure, editor-independent modules. The
**`json-schema-toolkit`** (command `jstk`) CLI is a second front end over that same core, so you
can run the exact engine the VS Code extension uses in CI, pre-commit hooks, or
any terminal. No VS Code, no Python.

It is published as its own npm package and reuses the extension's core directly,
so a fix in the engine fixes both front ends — the CLI never forks the logic.
It is released together with the extension and carries the same version number,
so `jstk --version` tells you which extension release its engine matches.

## Install

```sh
npm install -g json-schema-toolkit
# or, without installing:
npx json-schema-toolkit --help
```

## Commands

### `validate <data-file...> --schema <schema>`

Validate JSON / JSONC / JSONL / YAML / TOML data files against a schema, using
the same draft-aware Ajv pipeline as the editor. Exits `0` when valid, `1` when
there is at least one violation (each printed with its line when locatable).
Pass several files or glob patterns — see [Several files and globs](#several-files-and-globs).

The schema may be a path or an `http(s)` URL. External `$ref`s — to a sibling
file or to another URL — are loaded before validating, `format`s such as
`email` and `date-time` are checked, and every document of a multi-document
YAML file (`---`) is validated, each error naming its document. A schema
written in a custom dialect has its meta-schema loaded the same way and is
validated under that meta-schema's draft; if it can't be loaded, one line on
stderr says so and validation goes on under the draft the keywords imply.

```sh
jstk validate config.yaml --schema config.schema.json
jstk validate package.json --schema https://json.schemastore.org/package.json
jstk validate 'config/**/*.{json,yaml}' --schema config.schema.json
```

### `lint <schema-file...>`

Report schema-quality findings — missing `description`/`$schema`, unknown
keywords, duplicate enums, and more. Exits `1` only when a finding is at
`warning` severity, so advisory hints don't fail your build. Keywords a custom
meta-schema declares are not reported as unknown when that meta-schema is a
local file (lint never fetches).

### `diff <old-schema> <new-schema>`

Show the classified changes between two schema versions. Add `--check` to reduce
them to a backward-compatibility verdict and adopt CI-friendly exit codes; add
`--strict` to also fail on changes the classifier cannot prove safe.

```sh
# Fail the build on a breaking (or, with --strict, unprovable) change
jstk diff api.v1.json api.v2.json --check --strict
```

External `$ref`s are compared by their text by default, so a change inside a
referenced file goes unnoticed. Add `--deep` to resolve each side's references
first, beside its own file and over HTTP, as `bundle` does. A change inside
`address.schema.json` is then classified like any other and names the file it
came from. A reference that can't be resolved on either side is reported as an
unclassified change, so `--check --strict` fails on it.

```sh
jstk diff v1/person.schema.json v2/person.schema.json --check --deep
```

### `bundle <schema-file>`

Resolve external `$ref`s — from the filesystem or over HTTP — into one
self-contained schema, collected under `$defs`. `--dereference` inlines the
targets instead. Each embedded `$defs` entry records its source in a
`$comment` (`Bundled from <id>`), so `graph` can still show where it came from
after flattening.

```sh
jstk bundle api/root.schema.json > api.bundled.json
```

### `migrate <schema-file> --to <draft>`

Convert a schema between drafts (`2020-12`, `2019-09`, `draft-07`). The migrated
schema is written to stdout and the list of changes to stderr, so stdout stays a
clean, pipeable schema.

Unsupported recursive/dynamic reference keywords are left unchanged and listed
on stderr for manual review. Their pointers refer to the **migrated output**.
With `--json`, advisory entries are in a separate `notes` array; `changes`
contains only actual schema rewrites and stays empty for note-only results.
<!-- spec:F22-FR-13 -->

```sh
jstk migrate legacy.schema.json --to 2020-12 > modern.schema.json
```

### `infer <data-file> [--to <draft>] [--plain]`

Infer a schema from an existing data file (JSON/JSONC/JSONL/YAML/TOML). A JSONL
file infers over the array of its records. `--to` selects the declared
meta-schema (`2020-12`, `2019-09`, `draft-07`) and defaults to `2020-12`, the
latest draft.

```sh
jstk infer config.json > config.schema.json
jstk infer config.json --to draft-07 > config.schema.json
```

### `sample <schema-file> [--invalid]`

Generate a valid sample instance from a schema, resolving same-document `$ref`s.
If the schema is unsatisfiable, it reports the failing keyword(s) and exits with
the data-error code rather than emitting an invalid document.

```sh
jstk sample config.schema.json
```

With `--invalid` it prints a schema test suite instead. Each `invalid` case
breaks exactly one constraint, is named after the keyword and its schema
location, and has its `errors` pre-filled. The constraints that cannot be broken
in isolation are listed on stderr. The suite's `schema` names the schema file
beside it:

```sh
jstk sample config.schema.json --invalid > config.schema.test.json
jstk test config.schema.test.json
```

### `types <schema-file> [--lang <id>]`

Generate typed source from a schema. External `$ref`s are bundled first, so the
generator runs on a self-contained document. `--lang` selects the target
(`typescript` — the default — `python`, `go`, `rust`, `java`, `csharp`,
`kotlin`, `swift`, `dart`, `cpp`).

```sh
jstk types api.schema.json --lang go > api.go
```

### `coverage <data-file...> --schema <schema>`

Report which of a schema's declared properties the data actually exercises —
a quick way to spot fields your fixtures never touch. Accepts one or more data
files of any supported format (including JSONL); coverage is unioned across
every record of every file.

```sh
jstk coverage sample-data.json --schema api.schema.json
jstk coverage fixtures/*.json events.jsonl --schema api.schema.json
```

### `validate <dir> --workspace`

Scan a directory and validate every data file that carries an inline `$schema`
binding against that schema, printing a grouped Markdown report. Exits `1` if any
file has a validation or binding error.

```sh
jstk validate ./config --workspace
```

### `graph <schema-file> [--svg]`

Print the schema's `$ref` dependency graph — an adjacency list by default, or an
SVG diagram with `--svg`. External and unresolved refs are shown without being
fetched, and cycles are flagged. Each node also shows its `type` and a
truncated `description` when known; a `$defs` entry produced by `bundle`
(carrying a `Bundled from <id>` `$comment`) shows that original source too.

```sh
jstk graph api.schema.json          # adjacency list + summary
jstk graph api.schema.json --svg > api-refs.svg
```

## Several files and globs

`validate --schema` and `lint` take any number of files and glob patterns:
`*` and `?` match within one path segment, `**` matches any number of
segments, and `{a,b}` either alternative. `jstk` expands the patterns itself,
over the same directory walk `validate --workspace` uses (skipping
`node_modules`, `.git`, `dist`, `out`, `coverage`, and never following a
symbolic link to a directory — a link to a file is matched like the file), so
**quote them** and they
behave the same in every shell, Windows included. Each file is reported, then
one summary line, and the exit code is the most severe outcome across the files
(a file that cannot be read outranks a finding). A pattern that matches no file
is a usage error (`64`), so a mistyped path cannot pass a CI step vacuously.

## CI report formats

`validate`, `lint`, `diff --check` and `test` accept `--format <text|json|github|sarif|junit>`:

| Format | Output |
|--------|--------|
| `text` | The human report (default). |
| `json` | The `--json` payload (`--json` is an alias). |
| `github` | One [workflow command](https://docs.github.com/actions/reference/workflow-commands-for-github-actions) per finding (`::error file=…,line=…::message`, or `::warning`), so findings show inline on a pull request. |
| `sarif` | A SARIF 2.1.0 log, one result per finding — upload it with `github/codeql-action/upload-sarif` for code scanning. |
| `junit` | A JUnit XML report: one test case per file, or per suite case for `test`. |

The exit code never depends on the format: a run with findings still exits
`1`, so a step that writes a report fails the job as well. To upload the
SARIF log of a failing run, give the upload step `if: always()`.

```yaml
- run: npx json-schema-toolkit validate 'config/**/*.json' --schema config.schema.json --format github
- run: npx json-schema-toolkit lint 'schemas/*.json' --format sarif > lint.sarif
- if: always()
  uses: github/codeql-action/upload-sarif@<sha> # pin by SHA
  with:
    sarif_file: lint.sarif
```

## pre-commit hooks

The repository publishes a `.pre-commit-hooks.yaml` for the
[pre-commit](https://pre-commit.com) framework, with `jstk-validate` and
`jstk-lint` hooks that run the CLI release matching the tag on the staged files
(through `npx`, so Node.js 20+ must be on `PATH`). `jstk-validate` checks every
staged JSON, JSONC, YAML and TOML file except schema files (`*schema.json`,
`*schema.yaml`), so narrow it with `files:` to the data the schema describes;
`jstk-lint` checks the schema files:

```yaml
repos:
  - repo: https://github.com/samdidos/vscode-json-schema-preview
    rev: v0.25.0
    hooks:
      - id: jstk-validate
        args: [--schema, schemas/config.schema.json]
        files: ^config/.*\.json$
      - id: jstk-lint
```

## Global options & exit codes

`--json` switches any command to machine-readable output. `-h`/`--help` and
`-v`/`--version` behave as usual, and `jstk <command> --help` prints the usage.

Each command accepts only its own options, so a misspelt one (`--shcema`) is a
usage error (exit `64`) instead of being silently ignored. Put `--` before a
file name that starts with `-`.

Remote schemas, and the schemas they reference, are fetched with a 30-second
timeout per request; set the `JSTK_FETCH_TIMEOUT_MS` environment variable to
change it.

| Code | Meaning |
|------|---------|
| `0` | Success / clean |
| `1` | A finding, or a failed `diff --check` |
| `2` | `diff --check --strict` — compatibility unknown |
| `64` | Usage error (bad arguments) |
| `65` | Data error (a file that cannot be read or parsed) |

These codes are stable across every command, so each one drops straight into a
pipeline step.
<!-- spec:F27 end -->

<!-- spec:F29 -->
### `test <suite-file...>`

Runs one or more `*.schema.test.json` suites (see
[schema tests](/guide/lifecycle#guarding-schema-tests)).

```sh
jstk test contracts/*.schema.test.json
```

Exit `0` when every case passes, `1` on a failing case, `65` on a malformed
suite or an unloadable schema. `--json` emits the per-case result.

<!-- spec:F33 -->
### `mcp`

Serves the toolkit's deterministic capabilities over the
[Model Context Protocol](https://modelcontextprotocol.io) on stdio, so any
MCP-speaking agent can validate, lint, diff, bundle, infer, sample, measure
coverage and run schema tests against ground truth instead of guessing.

```sh
jstk mcp
jstk mcp --root ./schemas --root ./config   # confine to these directories
jstk mcp --no-network                        # fetch nothing: local files only
```

Every file argument a tool receives must lie inside the server's roots — its
working directory, or each `--root` — and a path outside all of them is
refused as a tool error, comparing real paths so a symlink cannot lead out. A
relative path resolves against the working directory when that is inside a
root, so the example above reads `config/a.json` from `./config`, and against
the first `--root` otherwise.
By default the server fetches schema URLs and remote `$ref`s, as `jstk validate`
does. Start it with `--no-network` to fetch nothing: a schema URL becomes a tool
error and a remote `$ref` reports as unresolved. Use it when the agent should
work only from files on disk, for example in an offline or sandboxed
environment, or when a prompt must not be able to make the server request an
arbitrary URL (a schema URL or `$ref` the agent was told to load).

In this mode stdout carries protocol traffic only; diagnostics go to stderr.
See [Agent tools](/guide/ai#agent-tools) for client configuration.
