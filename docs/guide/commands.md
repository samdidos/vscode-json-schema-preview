# Commands

All commands are available in the **Command Palette** (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd> / <kbd>⌘⇧P</kbd>).

Commands that act on the current file are also available as **editor toolbar icons** when a JSON or YAML file is active (data-file commands such as **Validate This File** also appear for JSONL and TOML files).

---

<!-- spec:F01 start -->
## JSON Schema: Preview

**ID:** `jsonschema.preview`

Opens (or focuses) the preview panel for the active schema file. The panel renders the schema as visual documentation using `json-schema-for-humans`. A **Download** button in the bottom-right corner saves the generated output (HTML or Markdown, depending on the active template).

Disabled in untrusted workspaces — see [Workspace Trust](/guide/#workspace-trust).

The page runs only the scripts `json-schema-for-humans`' own templates load (jQuery, Bootstrap and Font Awesome from their CDNs). Anything else — a `<script>` in a description rendered with `description_safe_mode` off, or a script a custom template loads from another host — is blocked. Running the command again, or saving, refreshes the open panel in place and keeps your scroll position.

![Opening the preview panel from the editor toolbar](/demo-preview.gif)

| Toolbar | Command Palette |
|---------|----------------|
| ✅ (eye icon) | ✅ |
<!-- spec:F01 end -->

---

<!-- spec:F05 start -->
## JSON Schema: Edit (visual)

**ID:** `jsonschema.edit`

Opens a form-based editor panel for the active schema file. Edit the most common JSON Schema keywords without touching raw JSON. Saving from the form edits the source file like typing would — only the keys you changed, so formatting, comments and any unsaved edits in the text editor are kept, and **Undo** reverts it — and the preview reloads automatically. Values the form cannot show (a list of types, numeric enum values, a schema-valued `additionalProperties`, …) are left exactly as they are; the panel says how many.

![Editing schema keywords through the form editor](/demo-visual-editor.gif)

| Toolbar | Command Palette |
|---------|----------------|
| ✅ (pencil icon) | ✅ |
<!-- spec:F05 end -->

---

<!-- spec:F09 start -->
## JSON Schema: Configure Preview

**ID:** `jsonschema.configure`

Prompts for a settings scope (User, Workspace, or Workspace Folder), then opens that scope's `settings.json` with the `jsonschema.config` key ready to edit — creating it if the scope doesn't already have one. See [Preview Configuration](/guide/configuration#preview-configuration-file-or-settings) for how this setting relates to `.json-schema-preview-config.json` (the file always wins when both are present).

| Toolbar | Command Palette |
|---------|----------------|
| ✅ (gear icon) | ✅ |

---

## JSON Schema: Open Config File

**ID:** `jsonschema.openConfig`

Opens the `.json-schema-preview-config.json` configuration file directly in the editor. The file is discovered from the workspace folder that contains the active schema, with fallback to other workspace folders.

If the file has no `$schema`, one is added as its first key and nothing else in the file changes, comments and formatting included. For completion and validation, a `json.schemas` association for the file is added to that folder's `.vscode/settings.json`, unless one already covers it; associations in your user settings are left where they are.

| Toolbar | Command Palette |
|---------|----------------|
| — | ✅ |
<!-- spec:F09 end -->

---

<!-- spec:F04,F10,F12 start -->
## JSON Schema: Bind Schema…

**ID:** `jsonschema.bindToCurrentFile`

Shows a Quick Pick list of all schema files in the workspace and binds the selected schema to the currently active data file. The binding is written to VS Code's `json.schemas` / `yaml.schemas` settings at the scope you choose (workspace file, folder, or user), or inline as the file's own `$schema` field. A **Browse catalog…** entry searches SchemaStore and any configured private catalogs instead of pasting a URL. The status bar updates to show the bound schema name.

Also available via **right-click** in the editor and the **Explorer** context menu.

When a file has no explicit binding but VS Code already resolves a schema for it natively — from an installed extension's `jsonValidation` contribution, or a SchemaStore catalog match for a known config file (e.g. a commitlint config) — the status bar shows that schema with an **(auto)** suffix instead of "unbound", so it stays consistent with the validation VS Code provides. **Validate This File** uses that auto-resolved schema as well. Clicking still lets you set your own explicit binding.

A catalog entry binds purely by file name — nothing is written into the document and nothing is configured per project:

![A schema catalog binding a file by name, with the status bar showing the auto-resolved schema](/demo-schema-catalog.gif)

![Binding a data file to a schema from the Quick Pick, and the status bar picking it up](/demo-binding.gif)

Choosing the **Inline** scope writes the reference into the document itself, so the binding travels with the file:

![Binding a data file by writing $schema into the file itself](/demo-inline-binding.gif)

| Toolbar | Command Palette | Context Menu |
|---------|----------------|---|
| — | ✅ | ✅ |
<!-- spec:F04,F10,F12 end -->

---

<!-- spec:F03 start -->
## JSON Schema: Validate This File

**ID:** `jsonschema.validateFile`

Validates the active JSON, JSONC, JSONL, YAML, or TOML file against its bound schema (see [Bind Schema…](#json-schema-bind-schema)) using AJV. Errors appear in the **Problems** panel with precise line/column locations.

The schema's draft decides the rules: `$schema` selects draft-04, draft-06, draft-07, 2019-09 or 2020-12 (without one, the keywords the schema uses decide). A `$schema` naming a **custom meta-schema** — an in-house dialect, or OpenAPI 3.1's `https://spec.openapis.org/oas/3.1/dialect/base` — is loaded like an external `$ref`, and the schema is validated under the draft that meta-schema is written in; keywords of vocabularies the validator doesn't implement are treated as annotations. If the meta-schema can't be loaded, validation still runs under the draft inferred from the keywords, and a warning says so once per schema. External `$ref`s — to a file beside the schema, or to another URL — are loaded first, so a multi-file schema validates as a whole; on an automatic run (on save) remote ones come from the cache only. `format`s such as `email`, `uri` and `date-time` are checked, not just annotated. A YAML file with several `---` documents is validated document by document, and each error names its document.

![Validating a data file and seeing errors in the Problems panel](/demo-validation.gif)

If the file already has an inline `$schema` field the bound schema is inferred from it — no explicit binding needed. That field is validated as if it weren't there, so a strict schema (`additionalProperties: false`, `maxProperties`, closed `oneOf` branches) never trips over it — unless the schema itself declares or requires `$schema`, in which case its rules apply. Every other property, `$`-prefixed or not, is validated as data. If it has no binding at all but VS Code resolves a schema for it natively (the **(auto)** state shown in the status bar — see [Bind Schema…](#json-schema-bind-schema)), validation uses that schema too, rather than reporting "no schema bound".

| Toolbar | Command Palette |
|---------|----------------|
| ✅ (checkmark icon, data files only) | ✅ |
<!-- spec:F03 end -->

<!-- spec:F21 start -->
### Quick fixes for validation errors

In JSON, JSONC, JSONL, YAML and TOML files, the validation errors above carry a **lightbulb** (💡) offering a one-click repair when the fix is unambiguous: insert a **missing required property** with a type-appropriate placeholder, **remove an unexpected property**, replace a value that is outside an `enum`/`const` with an allowed one, or **coerce a mistyped scalar** (e.g. `"5"` → `5`) when the conversion is lossless. Only safe, mechanical fixes are offered — errors whose correct value can't be known (a `pattern`, a numeric bound, a `format`) have no quick fix. Fixes are computed against the file's current text, so they stay correct after edits and a fix whose target you've already removed simply disappears.

Each format is edited in place, in its own syntax: a YAML or TOML fix changes only the token or the lines involved and leaves your indentation, comments and line endings alone, and a JSONL fix stays on the line of the record it repairs. For those three formats every edit is checked before it is offered — the result must parse to exactly your data plus that one fix — so where a change can't be made cleanly (removing a whole TOML `[table]`, adding to an inline table, restructuring a YAML file whose layout can't be reproduced) no fix is shown rather than a risky one.

When a file has several problems that need no decision, the lightbulb also offers **Fix all N auto-fixable validation problems**: every missing required property, `const` and lossless coercion, plus an `enum` value or property name that is a clear near-miss. It never removes an unexpected property for you — that deletes data, so it stays an individual choice.
<!-- spec:F21 end -->

<!-- spec:F25 -->
For an `enum` mismatch the allowed values are **ranked by how close they are to what you typed**, so the likely-intended value is offered first rather than in schema order — type `"prod"` where the schema allows `["development", "staging", "production"]` and `Change to "production" (closest match)` leads the list. When the closest value is a clear near-miss (a typo, a wrong-case value, or an abbreviation like `prod`→`production`) it's marked the editor's **preferred** fix, so a single <kbd>⌘</kbd>/<kbd>Ctrl</kbd>+<kbd>.</kbd> applies it.

The same matching applies to **property names**: an unexpected property that is one slip away from a declared one the object doesn't have yet — `descripton` for `description`, `prot` for `port` — is offered `Rename to "description" (closest match)` ahead of the removal, as the preferred fix. Only the key is rewritten; its value stays put.

![Fixing a misspelt enum value and a misspelt property name in a YAML file with Fix all, then revalidating](/demo-quick-fix.gif)


---

<!-- spec:F06,F11 start -->
## JSON Schema: Generate Schema from This File

**ID:** `jsonschema.inferSchema`

Infers a JSON Schema from the active JSON, JSONC, JSONL, YAML, or TOML data file using `genson-js`. Opens the generated schema in a new editor tab beside the original. A great starting point for adopting schema-first workflows.

![Generating a schema from an existing JSON file](/demo-inference.gif)

The wand appears for any data file, regardless of whether it already has a schema bound (inline `$schema`, a settings binding, or a natively-resolved **(auto)** schema) — there's no reliable way to tell whether an existing binding means you'd never want to (re)generate a starting point from the file's current data, so the icon is always available.

| Toolbar | Command Palette |
|---------|----------------|
| ✅ (wand icon, data files without a schema) | ✅ |
<!-- spec:F06,F11 end -->

---

<!-- spec:F16 start -->
## JSON Schema: Generate Sample Data from This Schema

**ID:** `jsonschema.generateSampleData`

The inverse of inference: generates a valid example instance from the active JSON Schema, honouring `const`/`examples`/`default`/`enum` and common format/constraint keywords where present. Choose JSON or YAML output; the result opens in a new editor tab beside the schema. Useful for seeding fixtures or trying out a schema you just bound.

Pick **Invalid cases (schema test suite)** to get the opposite: documents that
should be *rejected*. Each one breaks exactly one constraint of an otherwise
valid sample: a missing required property, a wrong type, an out-of-range
number, a string that is too long or does not match its `pattern`, an extra
property where `additionalProperties` is `false`, and so on. Each case is named
after the keyword it breaks and where that keyword sits in the schema, e.g.
`minimum at #/properties/age/minimum`. A case is kept only when the validator
rejects it **for that keyword alone**. Constraints that cannot be broken in
isolation are listed and skipped: a keyword under `allOf`/`anyOf`/`oneOf`/`if`,
`contains`, `not`, or a `format`. The result is a
[schema test suite](#json-schema-run-schema-tests) whose `invalid` cases already
carry their expected `errors`. Save it as `<name>.schema.test.json` next to the
schema and it runs as-is.

![Generating a valid sample instance from a schema](/demo-sample-data.gif)

| Toolbar | Command Palette |
|---------|----------------|
| ✅ (beaker icon, schema files only) | ✅ |
<!-- spec:F16 end -->

---

<!-- spec:F20 start -->
## JSON Schema: Validate Workspace

**ID:** `jsonschema.validateWorkspace`

The "is my repo green?" button: one command that sweeps the whole workspace (all folders in a multi-root setup), validates every data file with a schema binding — settings-based at any scope, or an inline `$schema` — and lints every schema file with the F17 rule set. Findings land in the Problems panel on their real file locations, including files that aren't open; a binding whose schema can't be loaded gets a diagnostic pointing at the binding itself (the inline `$schema` line, or the settings-file line naming the schema). Each run replaces the previous run's diagnostics.

The run shows cancellable progress and finishes with a summary — files checked, valid, with errors, schemas linted, bindings failed — plus a **Copy Report** action that puts a per-folder Markdown report on the clipboard, ready to paste into a PR comment.

Discovery respects `files.exclude`/`search.exclude`, skips files over 1 MiB, and caps the scan at `jsonschema.workspaceValidation.maxFiles` (default 2000, noted in the report when hit). Remote schemas are read cache-first and fetched at most once per run; in an untrusted workspace they're served from the local cache only.

Turn on [`jsonschema.validation.onSchemaChange`](/guide/configuration#jsonschema-validation-onschemachange) to have a schema's data files re-validated automatically whenever you save that schema or a file it references.

![Sweeping the workspace and copying the per-folder Markdown report](/demo-workspace-validation.gif)

| Toolbar | Command Palette |
|---------|----------------|
| — | ✅ (when a workspace folder is open) |
<!-- spec:F20 end -->

---

<!-- spec:F23 start -->
## JSON Schema: Report Schema Coverage from Data

**ID:** `jsonschema.schemaCoverage`

The mirror of validation: instead of "is this data valid?", it answers "which parts of the schema does my data actually use?". Run it on a data file (JSON/JSONC/JSONL/YAML/TOML) that has a bound schema — inline `$schema` or a settings binding — and it reports how many of the schema's declared properties the data exercises, and lists the ones it never sets. For a JSONL file every record counts, and a property is exercised if it appears in any record.

Each unexercised property is highlighted on the schema file itself as a dimmed **Information** diagnostic (tagged _Unnecessary_) on its definition, so the gaps show up where you read the schema; re-running replaces the previous run's highlights. The summary offers a **Copy report** action that puts a Markdown list of the unexercised paths on the clipboard.

Coverage is a **heuristic presence** check, not validation: it walks named `properties` (through nested objects, array `items`, `allOf`/`anyOf`/`oneOf`, and same-document `$ref`), but does not resolve remote `$ref`, evaluate conditional applicability (`if`/`then`), or reason about `patternProperties`. An unexercised property means "worth a look", not "provably dead".

![Measuring which schema properties the data never exercises](/demo-schema-coverage.gif)

| Toolbar | Command Palette |
|---------|----------------|
| — | ✅ (on a data file) |
<!-- spec:F23 end -->

---

<!-- spec:F18 start -->
## JSON Schema: Generate Types from This Schema

**ID:** `jsonschema.generateTypes`

Generates typed declarations from the active JSON Schema — the compile-time counterpart of sample-data generation. A language picker offers **TypeScript** (the default) plus **Python, Go, Rust, Java, C#, Kotlin, Swift, Dart, and C++**, all emitted by the same deterministic engine. For TypeScript: `required` properties become mandatory members, `enum`s become unions of literal types, `description`s become TSDoc comments, and each `$defs` entry becomes a named declaration (recursive schemas self-reference and always terminate). Constraints no type system can express (`pattern`, `minimum`, `if`/`then`, …) are noted in each language's doc-comments instead of being silently dropped.

After the language pick, choose the destination: a **new untitled editor** (default), or **Save to a file…** — a native save dialog pre-filled with `<schema-name>.<ext>` next to the schema, which writes the file and opens it. **Java** is special: the language requires one file per class, so saving asks for a **folder** instead and writes every generated `.java` file into it (confirming first if any would be overwritten), then opens the top-level class; the untitled editor shows all classes in one document separated by `// <FileName>.java` banners as a preview. Cancelling either dialog falls back to the untitled editor, so generated output is never lost.

External `$ref`s are resolved with the same machinery as bundling — relative files from disk, remote refs preferring the local schema cache and using stored credentials — before any code is generated; output is deterministic per language, so regenerated files only change when the schema does. Also offered from the **Bind Schema…** success notification, right after binding a data file.

![Picking a target language and generating typed declarations from a schema](/demo-codegen.gif)

| Toolbar | Command Palette |
|---------|----------------|
| ✅ (interface icon, schema files only) | ✅ |
<!-- spec:F18 end -->

---

<!-- spec:F14 start -->
## JSON Schema: Bundle / Dereference Schema

**ID:** `jsonschema.bundleSchema`

Flattens a multi-file schema into one self-contained document, opened in a new editor tab — the source file is never modified. Two modes:

- **Bundle** — external refs are pulled into `$defs` and rewritten to local pointers (round-trippable). Each embedded entry also records where it came from in a `$comment` (`Bundled from <id>`), so the source isn't lost once the ref is flattened — the [`$ref` graph](#json-schema-view-ref-dependency-graph) reads this back to show it.
- **Dereference** — refs are replaced inline by their targets (maximally portable); cyclic references are detected and kept as `$defs` refs so expansion always terminates.
- **Bundle to a file, kept in sync…** — bundles as above, but asks where to save the result and keeps that file up to date: whenever the root schema or a local file it references is saved, the bundle is rebuilt (after a short pause, so a burst of saves rebuilds once) and written over the file. A status bar item shows the bundles being kept in sync; click it, or run **JSON Schema: Stop Keeping Bundle in Sync** (`jsonschema.stopBundleSync`), to stop. Syncing also stops when the window closes. Offered only for a schema saved on disk.

Remote refs resolve using stored credentials and prefer an existing local cache entry over the network. Resolution runs under cancellable progress showing which document is currently being fetched. The root schema's `$schema`/`$id` are always preserved; any nested `$id` that would change resolution semantics after inlining is stripped and called out in the completion message. To bound memory on very large schema trees, the operation aborts with a clear error past a cap of 100 external documents.

![Bundling a multi-file schema into one self-contained document](/demo-bundling.gif)

| Toolbar | Command Palette |
|---------|----------------|
| ✅ (references icon, schema files only) | ✅ |
<!-- spec:F14 end -->

---

<!-- spec:F15 start -->
## JSON Schema: Diff Against Baseline

**ID:** `jsonschema.diffSchema`

Compares the active schema against a baseline — Git HEAD, another workspace file, or a remote URL — and classifies every change as **breaking**, **non-breaking**, **informational**, or **unclassified** for instance-document compatibility. Local `$ref`s are followed, so editing a definition is judged where it is used; `const`, `type`, `enum`, `anyOf`/`oneOf` branches, `dependentRequired`/`dependentSchemas`/`dependencies`, `$defs` and `patternProperties` changes are all classified (removing a definition that is still referenced is breaking; an unused one is informational). Shows a one-line summary with a button to open the full grouped report (a read-only document listing each change's JSON Pointer path and old → new values).

![Diffing a schema against its last committed version and reading the breaking changes](/demo-schema-diff.gif)

| Toolbar | Command Palette |
|---------|----------------|
| ✅ (diff icon, schema files only) | ✅ |
<!-- spec:F15 end -->

<!-- spec:F26 start -->
The summary leads with a one-word **verdict** — _backward-compatible_ or _NOT backward-compatible_ — so you can judge "can I ship this?" before reading the details. A new `required` name or a narrowed `type` is breaking; an added optional property or a relaxed constraint is not.

**Gate a PR in CI.** The same verdict is available headlessly, so an incompatible schema never merges by accident. It reuses the extension's own classifier — no duplicated logic:

```sh
npm run schema:compat -- path/to/old.schema.json path/to/new.schema.json
# exit 0 = backward-compatible, 1 = breaking. Add --strict to also fail on
# changes the classifier can't prove safe (exit 2), or --json for machine output.
```

A typical PR check diffs the proposed schema against its base-branch version and fails the job on a non-zero exit. Comparison is in-process and reads only the two files you pass it — nothing is fetched. Add `--deep` (or set `jsonschema.diff.deep` for the command and the CodeLens) to resolve each side's external `$ref`s first, so a change inside a referenced file is classified too.
<!-- spec:F26 end -->

---

<!-- spec:F24 start -->
## JSON Schema: View $ref Dependency Graph

**ID:** `jsonschema.refGraph`

Opens a bird's-eye view of the active schema's `$ref` dependencies in a side panel: which `$defs`/`definitions` reference which, and every external file or URL the schema pulls in. It's the middle ground between [`$ref` go-to-definition](/guide/#ref-navigation) (one reference at a time) and [Bundle / Dereference](#json-schema-bundle-dereference-schema) (flatten them all) — a way to *see the shape* of a schema: unused definitions show up as isolated nodes, unresolved pointers are flagged, and reference cycles (a schema that can't be flattened trivially) are called out.

The panel is a static, **script-free** rendering (locked-down CSP): a left-to-right layered diagram (nodes ordered by dependency depth from the root) plus a text adjacency list beside it, so it reads the same with or without the diagram. Each node also shows its `type` and a truncated `description` when the subschema declares them, right under its name. By default nothing is fetched — external references are shown as endpoints by their URI. If the schema has any, you're asked (every time, never automatically) whether to resolve them — the question says how many local files and how many URLs, and mentions the network only when there are URLs; accepting reads or fetches each external document using the same credentials (F07) and cache (F08) as [Bundle / Dereference](#json-schema-bundle-dereference-schema), follows its own `$defs`/refs the same way, and recurses up to `jsonschema.refGraph.maxDepth` documents deep (default 3, configurable) before leaving the rest as unfetched endpoints. A document that fails to resolve shows up as an error node instead of aborting the whole graph. A schema with no `$ref` reports "nothing to graph" and opens no panel. Running the command again reuses the open panel, and saving the schema redraws it from the saved text (local references only, until you run the command again to resolve external ones). The diagram uses your editor theme's colours.

If the schema was itself produced by **Bundle** (below), each folded-in `$defs` entry still shows the external source it came from — bundling records that provenance in a `$comment` (`Bundled from <id>`) precisely so the graph can recover it later, rather than the origin disappearing once refs are flattened into local pointers.

![Viewing a schema's $ref dependency graph, including a cycle](/demo-ref-graph.gif)

| Toolbar | Command Palette |
|---------|----------------|
| — | ✅ (schema files only) |
<!-- spec:F24 end -->

---

<!-- spec:F22 start -->
## JSON Schema: Migrate to Draft…

**ID:** `jsonschema.migrateDraft`

Rewrites the active schema between drafts — **draft-07**, **2019-09**, and **2020-12** — applying the well-known keyword changes and reporting exactly how many it made. Upgrading modernises `id` → `$id`, boolean `exclusiveMinimum`/`exclusiveMaximum` → their numeric form, `definitions` → `$defs` (with local `$ref`s rewritten to match), tuple `items` → `prefixItems` (and `additionalItems` → `items`), and splits `dependencies` into `dependentRequired`/`dependentSchemas`; downgrading reverses each of these. When a schema already uses both forms, the entries are merged rather than overwritten, and two entries for the same property are combined (property lists are joined; anything else is wrapped in an `allOf`) and listed among the changes. The transform recurses through every subschema and, like the diff command, leaves anything it cannot safely convert untouched rather than guessing. The result opens in a new editor beside the source — JSON for JSON sources, YAML for YAML — so the original file is never modified; a schema that already conforms reports "nothing to migrate".

![Migrating a draft-07 schema to 2020-12, with the change list](/demo-draft-migration.gif)

Recursive reference keywords are preserved: `$recursiveRef`/`$recursiveAnchor`
belong to 2019-09, while `$dynamicRef`/`$dynamicAnchor` belong to 2020-12.
When the target draft does not define a keyword, a compact warning shows how many
keywords need manual review. Choose **Show details** to open the full note list;
its JSON Pointers refer to the **migrated output**, including renamed containers.
These notes are not counted as schema changes and do not open an identical schema
editor when there is nothing to rewrite. <!-- spec:F22-FR-13 -->

| Toolbar | Command Palette |
|---------|----------------|
| ✅ (swap icon, schema files only) | ✅ |
<!-- spec:F22 end -->

---

<!-- spec:F17 start -->
## JSON Schema: Insert $schema Declaration

**ID:** `jsonschema.lint.insertSchemaDeclaration`

Inserts a `$schema` declaration into the active schema file, prompting for which JSON Schema draft to target (2020-12 first). Offered as a quick fix by the built-in schema linter when a schema is missing this declaration — see [Configuration](/guide/configuration) for the linter's settings.

![A lint finding on a schema with no $schema, fixed from the lightbulb](/demo-schema-linting.gif)

| Toolbar | Command Palette |
|---------|----------------|
| — | ✅ |
<!-- spec:F17 end -->

---

<!-- spec:F07 start -->
## JSON Schema: Configure Schema Authentication…

**ID:** `jsonschema.configureSchemaAuth`

Sets up credentials for a remote schema host so the extension (and VS Code's language server) can fetch it. Supports:

- **GitHub OAuth** — signs in using your existing VS Code GitHub session; no token to paste.
- **Bearer token** — for Artifactory, private registries, or any HTTPS endpoint.
- **Basic auth** — username + password stored in your OS keychain via VS Code's Secret Storage API.

The command is also reachable from:
- The **lightbulb** that appears on the `$schema` line when VS Code can't fetch it
- The error message shown by **Validate This File** when the schema returns 401/403
- The **🔒 / 🔓 status bar item** in the bottom bar (click to configure)

| Toolbar | Command Palette |
|---------|----------------|
| — | ✅ |
<!-- spec:F07 end -->

---

<!-- spec:F08 start -->
## JSON Schema: Cache Schema Locally

**ID:** `jsonschema.cacheSchemaLocally`

Downloads the remote schema (using stored credentials) and saves it as a local file. Rewrites the `json.schemas` / `yaml.schemas` entry to point at the local copy so VS Code's built-in JSON language server and the Red Hat YAML extension both see it — eliminating the red squiggle and restoring IntelliSense. Can also be revalidated automatically — see `jsonschema.cache.autoRefresh` in [Configuration](/guide/configuration).

The command is hidden from the Command Palette on purpose — it needs a remote URL to act on, so it is offered where one exists: put the cursor on a remote `$schema` line and it appears in the quick fixes (<kbd>Ctrl</kbd>+<kbd>.</kbd>), alongside **Configure authentication**.

![Caching a remote schema locally from the quick fix on the $schema line](/demo-schema-cache.gif)

| Toolbar | Command Palette |
|---------|----------------|
| — | ✅ (hidden from palette by default) |

---

## JSON Schema: Refresh Schema Cache

**ID:** `jsonschema.refreshSchemaCache`

Re-downloads a previously cached schema from its original remote URL. Use this when the remote schema has changed and you want the local cache to reflect the latest version.

| Toolbar | Command Palette |
|---------|----------------|
| — | ✅ |
<!-- spec:F08 end -->

---

<!-- spec:F29 start -->
## JSON Schema: Run Schema Tests

**ID:** `jsonschema.runSchemaTests`

Runs the declarative test suites that pin what a schema must accept and must
reject. On a `*.schema.test.json` file it runs that suite; on a **schema** file
it runs every suite in the workspace whose `schema` resolves to it, and reports
the aggregate.

Failing cases appear as errors on the failing case in the suite file, and each
run replaces the previous run's diagnostics. The summary offers **Copy report**.

Turn on [`jsonschema.tests.onSave`](/guide/configuration#jsonschema-tests-onsave)
to re-run the guarding suites automatically whenever you save a schema or a
file it references.

![Running a schema test suite and landing on the failing case](/demo-schema-tests.gif)

The suite format, the `errors` keyword-matching rule, and the CI story are in
[The schema lifecycle](/guide/lifecycle#guarding-schema-tests).

| Toolbar | Command Palette |
|---------|----------------|
| — (JSON Schema submenu) | ✅ |
<!-- spec:F29 end -->

---

<!-- spec:F30 start -->
## JSON Schema: Extract to $defs… / Inline this $ref / Remove Unused Definitions

**IDs:** `jsonschema.refactor.extractDefinition`, `jsonschema.refactor.inlineRef`,
`jsonschema.refactor.removeUnusedDefinitions`

Schema-aware structural edits, offered as **Refactor** code actions where they
apply. Renaming a definition uses the editor's own <kbd>F2</kbd> gesture and
rewrites every reference; <kbd>Shift</kbd>+<kbd>F12</kbd> finds them all.

Each operation refuses rather than guessing when it cannot preserve meaning —
see [Restructuring](/guide/lifecycle#restructuring-refactorings) for the rules and
what "unused" means transitively. JSON/JSONC only.

| Toolbar | Command Palette | Code action |
|---------|----------------|---|
| — (JSON Schema submenu) | ✅ | ✅ |
<!-- spec:F30 end -->

---

<!-- spec:F32 start -->
## AI commands

**IDs:** `jsonschema.ai.describeProperties`, `jsonschema.ai.draftSchema`,
`jsonschema.ai.enrichSchema`, `jsonschema.ai.explainDiagnostic`,
`jsonschema.ai.generateRealisticData`, `jsonschema.ai.migrationNotes`

Optional, opt-in drafting help through VS Code's own Language Model API — off by
default, verified against this project's engines before anything is offered, and
never applied without a preview.

See [AI assistance](/guide/ai#ai-assisted-authoring) for what each one does, the
guarantees, and exactly what is sent.

| Toolbar | Command Palette |
|---------|----------------|
| — (JSON Schema submenu) | ✅ |
<!-- spec:F32 end -->

<!-- spec:F06 start -->
### What inference adds beyond structure

Structural inference says `type: string` for an e-mail address. A deterministic
enrichment pass then adds what only the values reveal:

- a **`format`** (`email`, `uri`, `date-time`, `date`, `uuid`, `ipv4`) when
  **every** observed value at a path matches it — one mismatch means no format,
  because a wrong format turns valid data invalid;
- an **`enum`** when a path repeats a small closed set across enough records
  (at least 4 observations, at most 5 distinct values, repeating at least half
  the time). A single document never yields an enum — that would freeze
  first-seen data into a contract.

The pass is additive and pure: nothing the structural pass produced is removed,
renamed or retyped. Pass `--plain` to the CLI's `infer` to skip it. The optional
model-assisted **Enrich Inferred Schema** ([AI](/guide/ai)) builds on this
deterministic pass rather than replacing it.
<!-- spec:F06 end -->
