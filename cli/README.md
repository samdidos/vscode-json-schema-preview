# json-schema-toolkit

A standalone, editor-free command-line interface for JSON Schema — the same
engine that powers the [**JSON Schema Preview** VS Code
extension](https://github.com/samdidos/vscode-json-schema-preview), packaged so
you can run it in CI, pre-commit hooks, or any terminal. No VS Code required.

The installed command is **`jstk`**.

It reuses the extension's pure core modules directly (validation, linting,
diff, bundling, migration), so a fix in the engine fixes both front ends — the
CLI never forks the logic.

## Install

The package has no dependencies to install: its libraries (Ajv, `yaml`,
`smol-toml`, quicktype and others) are compiled into the one `dist/cli.js`
file, which is why npm lists "0 dependencies". Their licences are in
`dist/THIRD-PARTY-NOTICES.txt`. A security fix in one of them reaches you
through a new release of this package, not through `npm audit`.

```sh
npm install -g json-schema-toolkit   # then run:  jstk --help
# or run without installing:
npx json-schema-toolkit --help
```

## Commands

| Command | What it does |
|---------|--------------|
| `validate <data-file...> --schema <schema>` | Validate JSON/JSONC/JSONL/YAML/TOML data files (or quoted globs such as `'config/**/*.json'`) against a schema — a path or an `http(s)` URL. Draft-aware (draft-04 to 2020-12), follows external `$ref`s, checks `format`s, and validates each document of a multi-document YAML file. |
| `validate <dir> --workspace` | Validate every data file under a directory that carries an inline `$schema` binding; prints a grouped report. |
| `lint <schema-file...>` | Report schema-quality findings for files or quoted globs (missing `description`/`$schema`, unknown keywords, duplicate enums, …). |
| `diff <old-schema> <new-schema>` | Show the classified changes between two schemas. Add `--check` to gate on backward-compatibility, `--strict` to also fail on unclassified changes. |
| `bundle <schema-file>` | Resolve external `$ref`s into one self-contained schema (`$defs`). `--dereference` inlines them instead. |
| `migrate <schema-file> --to <draft>` | Convert a schema to `2020-12`, `2019-09`, or `draft-07`. |
| `infer <data-file> [--to <draft>] [--plain]` | Infer a schema from a data file — 2020-12 by default, `--to` picks `2019-09` or `draft-07`; `--plain` skips the `format`/`enum` hints read from the values. |
| `sample <schema-file>` | Generate a valid sample instance from a schema. |
| `types <schema-file> [--lang <id>]` | Generate typed source (TypeScript, Python, Go, Rust, Java, C#, Kotlin, Swift, Dart, C++). |
| `coverage <data-file...> --schema <schema>` | Report which of a schema's declared properties the data exercises — several data files are combined. |
| `graph <schema-file> [--svg]` | Print the `$ref` dependency graph as an adjacency list, or an SVG with `--svg`. |
| `test <suite-file...>` | Run `*.schema.test.json` suites: each case states whether an instance should be valid. |
| `mcp` | Serve the same tools over the Model Context Protocol on stdio (see below). |

Global options: `--json` (machine-readable output), `-h`/`--help`, `-v`/`--version`.
`validate`, `lint`, `diff --check` and `test` also take `--format <text|json|github|sarif|junit>`
for CI: GitHub workflow annotations, a SARIF 2.1.0 log, or a JUnit XML report. Globs
(`*`, `**`, `?`, `{a,b}`) are expanded by `jstk` itself, the same on every platform;
a pattern matching nothing is a usage error. The repository also publishes
`jstk-validate` and `jstk-lint` hooks for [pre-commit](https://pre-commit.com).
`jstk <command> --help` prints the usage. Each command accepts only its own
options: a misspelt one (`--shcema`) is a usage error (exit `64`) rather than
silently ignored; put `--` before a file name that starts with `-`.

Remote schemas and the schemas they reference are fetched with a 30-second
timeout per request; set `JSTK_FETCH_TIMEOUT_MS` to change it.

## Exit codes

| Code | Meaning |
|------|---------|
| `0` | Success / clean |
| `1` | A finding, or a failed `diff --check` |
| `2` | `diff --check --strict` — compatibility unknown |
| `64` | Usage error (bad arguments) |
| `65` | Data error (a file that cannot be read or parsed) |

Stable exit codes make every command CI-friendly:

```sh
# Fail the build on a breaking schema change
jstk diff api.v1.json api.v2.json --check --strict

# Validate every config against its schema (a path or a URL)
jstk validate config.yaml --schema config.schema.json
jstk validate package.json --schema https://json.schemastore.org/package.json
```

## Examples

```sh
# Lint a schema, machine-readable
jstk lint user.schema.json --json

# Bundle a multi-file schema for publishing
jstk bundle api/root.schema.json > api.bundled.json

# Migrate a draft-07 schema to 2020-12 (changes are reported on stderr)
jstk migrate legacy.schema.json --to 2020-12 > modern.schema.json

# Infer a schema from a data file, then generate a sample instance from a schema
jstk infer config.json > config.schema.json          # 2020-12; --to draft-07 for older tools
jstk sample config.schema.json

# Generate types, or measure how much of a schema your data exercises
jstk types api.schema.json --lang go > api.go
jstk coverage sample-data.json --schema api.schema.json

# Validate a whole tree, and inspect a schema's $ref structure
jstk validate ./config --workspace
jstk graph api.schema.json          # add --svg for a diagram
```

## License

MIT © Samuel Cardinal. Part of the
[json-schema-preview](https://github.com/samdidos/vscode-json-schema-preview)
project.

## MCP server

`jstk mcp` serves the same tools over the [Model Context Protocol](https://modelcontextprotocol.io)
on stdio, for any agent that speaks it:

```jsonc
{ "mcpServers": { "json-schema": { "command": "npx", "args": ["-y", "json-schema-toolkit", "mcp"] } } }
```

Tools read only files inside the server's roots — its working directory, or each
`--root <dir>` — compared as real paths. They fetch schema URLs and remote
`$ref`s unless the server is started with `--no-network`, which keeps them to
local files.

The package carries a `server.json` for the open
[MCP Registry](https://registry.modelcontextprotocol.io), where each release is
listed as `io.github.samdidos/json-schema-toolkit`.
