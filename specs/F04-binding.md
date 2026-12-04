# F04 — Schema–File Binding

## Overview

The extension allows users to associate (bind) a JSON Schema file with one or more
data files. Bindings are stored in VS Code's standard `json.schemas` / `yaml.schemas`
settings entries so both the extension and VS Code's built-in language server
recognise them.

## User Stories

- As a developer, I want to bind `data/user.json` to `schemas/user.schema.json`
  so validation and IntelliSense work without adding `$schema` to every file.
- As a team lead, I want bindings committed in `.vscode/settings.json` so all
  team members get them automatically.

## Functional Requirements

### Binding Command

- **F04-FR-01** The command `jsonschema.bindToCurrentFile` MUST present a Quick
  Pick list of all JSON Schema files discovered asynchronously in the open
  workspace folder(s): a `.json`/`.yaml`/`.yml` file outside `node_modules`,
  `dist` and `.git` that is named `*.schema.json|yaml|yml` or whose `$schema`
  names a JSON Schema meta-schema. A data file whose `$schema` points at the
  schema it conforms to MUST NOT be listed.
- **F04-FR-02** The user MUST be prompted to choose a scope: **Workspace file**
  (only when a `.code-workspace` file exists), **Workspace folder**, or **User**.
- **F04-FR-03** The binding MUST be written to the appropriate
  `json.schemas` / `yaml.schemas` VS Code setting at the chosen scope.
- **F04-FR-04** A YAML data file (`.yaml` / `.yml`) MUST be bound via
  `yaml.schemas`; all other supported formats MUST use `json.schemas`.

### Status Bar

- **F04-FR-05** The status bar item MUST be visible whenever a supported data
  file (JSON, JSONC, JSONL, YAML, YML) is the active editor.
- **F04-FR-06** When a schema is bound the status bar item MUST display
  `$(check) <label>` and a tooltip showing the full schema path and a hint to
  click to change or remove. The **whole visible label MUST be at most 20
  characters** (the codicon is a glyph and does not count), so the item cannot
  grow unbounded and push other status-bar items off-screen; the **full,
  untruncated** path MUST remain visible in the tooltip.

  Three rules make those 20 characters carry information rather than
  punctuation:

  1. **No `Schema: ` prefix on a bound state.** It cost 8 of the 20 characters
     to repeat what the icon and the tooltip already say. The unbound state
     keeps its wording (`Schema: unbound`) because there is no file name there
     for the icon to be *about*.
  2. **A redundant schema suffix MUST be dropped from the label** — a trailing
     `.schema.json` / `.schema.yaml` / `.schema.yml` becomes nothing, and a
     plain `.json` / `.yaml` / `.yml` extension is dropped too. Nearly every
     schema file ends the same way, so those characters distinguish nothing:
     `order-request.schema.json` shown as `order-request` is both shorter and
     more informative than `…quest.schema.json`.
  3. **What remains MUST be middle-truncated**, not start-truncated, keeping
     the head and the tail around a single ellipsis. Once the common extension
     is gone the *beginning* of a name is its most distinguishing part, which
     start-truncation would be the one thing to throw away.
- **F04-FR-07** When no schema is bound **and no native schema is detected
  (F04-FR-15)** the status bar item MUST display `$(circle-slash) Schema:
  unbound` with a tooltip offering to bind one.
- **F04-FR-08** Clicking the status bar item MUST execute `jsonschema.bindToCurrentFile`.
- **F04-FR-15** When the file has no explicit binding (neither inline `$schema`
  nor a settings binding) but matches a schema that VS Code resolves natively —
  an installed extension's `contributes.jsonValidation` `fileMatch`, or a
  SchemaStore/user-catalog entry (F12) when the catalog is enabled — the status
  bar item MUST reflect that resolved schema with an informational **auto** state
  (`$(check) Schema: <name> (auto)`) instead of `$(circle-slash) unbound`, so the
  bar stays coherent with the validation VS Code already provides. The tooltip
  MUST say where the schema came from without overclaiming — an installed
  extension's contribution, or a file-name match in the schema catalog (which
  may be a private catalog VS Code itself does not know, or a YAML/TOML file
  VS Code does not validate) — and that JSON Schema Preview's own features use
  it until an explicit binding is set (the click target is unchanged,
  F04-FR-08). Detection MUST be synchronous in the status-bar refresh
  path (extension contributions are in-memory; the catalog is read from its
  existing cache); the catalog MAY be warmed once per session in the background,
  reusing F12's fetch under its existing `jsonschema.catalog` config gate — it
  introduces no new network category beyond the catalog fetch F12 already makes.
  An explicit binding (F04-FR-06) always takes precedence over the auto state.
- **F04-FR-16** The status bar item MUST be created with an explicit entry
  **id** and MUST set a human-readable **`name`**. VS Code lists status bar
  entries in its right-click *hide* menu by `name`, falling back to the
  contributing extension's display name when none is set, and persists a
  user's hide choice by entry id. Without both, this extension's two entries
  (this one and F07-FR-16's) appear in that menu as two identically labelled
  **JSON Schema Preview** rows, so a user who wants to hide one cannot tell
  which is which — and the generated id is positional, so the hidden entry can
  change when creation order does. The `name` MUST describe the entry, not the
  extension.

### Context and Explorer Menus

- **F04-FR-09** The **Bind Schema…** entry MUST appear in the editor context menu
  for supported data files.
- **F04-FR-10** The **Bind Schema…** entry MUST appear in the Explorer context
  menu for files with extensions `.json`, `.jsonc`, `.jsonl`, `.yaml`, `.yml`.

### Local Cache Redirection

- **F04-FR-11** When a schema is cached locally (see F08) the binding that
  previously pointed at the remote URL MUST be updated to point at the local
  cache path.

### Legacy Cleanup

- **F04-FR-12** On startup the extension MUST silently clean up any session-scoped
  temporary bindings written by older versions of the extension.

### Local Schema Path Resolution

- **F04-FR-13** When the picked schema is a local file, the stored `url` /
  `$schema` value MUST be a `./`-prefixed relative path **only** for
  WorkspaceFolder scope **and only when the schema file lives in the same
  workspace folder as the data file being bound**. In every other case the
  value MUST be the absolute file system path, because:
  - a relative `url` is resolved against the **data file's** workspace folder
    (both by VS Code's language servers reading the folder's
    `.vscode/settings.json` and by this extension's own validator), so a path
    made relative to a *different* workspace folder of a multi-root workspace
    would silently resolve inside the wrong project;
  - relative `json.schemas` / `yaml.schemas` `url` resolution is documented
    as unreliable once the setting is defined outside a single folder's own
    `.vscode/settings.json` (see microsoft/vscode#156006, #181187, #92348),
    which previously caused schema loading to silently fail for
    Workspace-scoped bindings; and
  - User (Global) settings apply machine-wide and have no single workspace
    folder to resolve a relative path against.
  - When the picked schema file is outside the workspace entirely, the
    absolute path MUST be used regardless of scope (pre-existing behaviour).

### Reading Back a Binding

- **F04-FR-14** Any code that determines whether the *active* document has a
  bound schema (the status bar, the validator, F08's cache auto-revalidation)
  MUST resolve `json.schemas` / `yaml.schemas` the same way VS Code itself
  does for that document: scoped to the document's own resource (so a
  WorkspaceFolder-scoped entry written in a *different* folder's
  `.vscode/settings.json` is correctly excluded), and checked against
  **every** scope that can hold a binding for that document — Global,
  Workspace, and the document's own WorkspaceFolder — since a workspace can
  contain bindings written at different scopes for different files
  simultaneously. Matching MUST try both path forms a binding can be stored
  in (plain folder-relative, from WorkspaceFolder/Global scope, and
  workspace-root-relative with a folder-name prefix, from Workspace scope in
  a multi-root workspace — see F04-FR-13 and `relFileForTarget`), since which
  form applies depends on which scope produced the entry, not on which scope
  is being read.

## Acceptance Criteria

1. Binding `person-valid.json` to `person.schema.json` at Workspace scope adds an
   entry to `.vscode/settings.json` under `json.schemas`.
2. The status bar shows `$(check) Schema: person.schema.json` after binding.
3. After removal the status bar reverts to `$(circle-slash) Schema: unbound`.
4. Binding a local schema at Workspace or User scope stores the absolute file
   system path; binding the same schema at WorkspaceFolder scope stores a
   `./`-relative path instead (F04-FR-13).
5. In a multi-root workspace, binding a schema that lives in a *different*
   workspace folder than the data file stores the absolute path at every
   scope — never a `./`-relative path that would resolve inside the data
   file's own folder (F04-FR-13).
6. In a multi-root workspace with two folders, a WorkspaceFolder-scoped
   binding written in folder A is recognised by the status bar and validator
   for files in folder A, and does not leak into folder B; a Workspace-scoped
   binding (folder-prefixed `fileMatch`) is recognised for the file it names
   regardless of which folder is currently active (F04-FR-14).

## History

- **2026-12-04** — F04-FR-01: spelled out the discovery rule, which now
  excludes data files carrying a `$schema` (they were listed as schemas) and
  includes `*.schema.*` files without one.

- **2026-12-04** — F04-FR-15: the auto-state tooltip no longer says a catalog
  match is "resolved automatically by VS Code" (untrue for private catalogs and
  YAML/TOML files), and no longer contradicts the code about which schema the
  extension's own features use.

- **2026-09-16** — Added F04-FR-16: give the status bar item an explicit id and
  `name`. Both of the extension's status bar entries previously fell back to
  the extension's display name, which made VS Code's own "hide this entry"
  context menu list two indistinguishable **JSON Schema Preview** rows. Naming
  them is what makes the entry individually hideable — the same control a user
  reaches for when this item and VS Code's native *JSON Validation Status*
  language-status item say overlapping things.

- **2026-09-09** — Tightened F04-FR-06 from "the basename is ~20 characters" to
  "the whole visible label is at most 20 characters". The old wording bounded
  only the file name, so the item still rendered as `Schema: order.schema.json`
  — 25 characters, because the `Schema: ` prefix and the shared extension were
  both outside the budget.

  Spending the 20 characters better mattered more than shrinking them. A
  straight cut would have made `order-request.schema.json` read
  `…quest.schema.json`, where twelve of the eighteen characters are the same
  for every schema in the workspace, and where the two obvious siblings
  `order-request` and `order-response` become indistinguishable. Dropping the
  redundant extension and truncating the *middle* instead of the start keeps
  the part that identifies the file: the same name now reads `order-request`,
  whole and unelided. The full path stays in the tooltip, unchanged.
