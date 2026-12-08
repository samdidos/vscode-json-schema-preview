# F03 — JSON / YAML Validation

## Overview

The extension validates JSON and YAML data files against a JSON Schema using AJV.
Errors are reported as VS Code diagnostics in the Problems panel.

## User Stories

- As a developer, I want to validate a data file against its schema so I can
  catch errors without running the application.
- As a CI engineer, I want validation errors surfaced as Problems so they are
  visible in VS Code's native UX.

## Functional Requirements

### Schema Resolution

- **F03-FR-01** When the active file has an inline `$schema` field the extension
  MUST use that URL/path as the schema without requiring an explicit binding.
- **F03-FR-02** When no inline `$schema` is present the extension MUST look up
  the bound schema via the workspace's `json.schemas` / `yaml.schemas` settings.
- **F03-FR-03** Remote schema URLs MUST be fetched using stored authentication
  credentials when available (see F07).
- **F03-FR-16** When the file has neither an inline `$schema` (F03-FR-01) nor a
  settings binding (F03-FR-02) but VS Code resolves a schema for it **natively**
  (an installed extension's `contributes.jsonValidation`, or a SchemaStore/user
  catalog entry — the same auto state the status bar shows per F04-FR-15), the
  validator MUST use that natively-resolved schema URL rather than report
  "No schema bound". The file is already schema-backed, so validation MUST
  recognise the auto binding and validate against it.
- **F03-FR-17** Validation MAY be re-run automatically when a bound data file is
  saved, governed by `jsonschema.validation.onSave` (default `off`; `bound`
  re-validates a file that already has a resolved binding, `always` also
  re-validates one whose binding resolves natively per F03-FR-16). Automatic
  runs MUST be silent — diagnostics only, no notification — and MUST NOT fetch a
  remote schema that is not already cached (F08), so saving never blocks on the
  network. This closes the gap for YAML, TOML, JSONL and authenticated schemas,
  which VS Code's own language servers do not validate live.

### Validation Execution

- **F03-FR-04** The command `jsonschema.validateFile` MUST run AJV against the
  resolved schema and the current file's content.
- **F03-FR-05** Validation MUST support JSON, JSONC, JSONL, YAML, and YML file
  formats.
- **F03-FR-06** JSONC files MUST have comments stripped before parsing.
- **F03-FR-07** JSONL files MUST be validated as an array of records (one per line).
- **F03-FR-14** A resolved **schema document** MUST be parsed according to its
  own source format, not assumed to be JSON: when the schema path/URL ends in
  `.yaml`/`.yml` it MUST be parsed as YAML (a remote copy is parsed by the
  *original* URL's extension, per F13-FR-06). This keeps the validator
  consistent with the other schema consumers (`SchemaRefProvider`,
  `SchemaBundleCommand`), which already resolve a schema document via
  `languageForSchemaSource` + `parseSchemaText`; loading a YAML-format schema
  MUST NOT fail with a JSON parse error.
- **F03-FR-15** The validator MUST select the AJV dialect matching the
  schema's declared `$schema`: a `$schema` naming JSON Schema **2020-12** MUST
  use `Ajv2020`, one naming **2019-09** MUST use `Ajv2019`, and any other
  value (draft-07/06/04) MUST use the default draft-07 `Ajv`. A **draft-04**
  schema MUST first be normalised to its draft-07 equivalent (`id` → `$id`,
  boolean `exclusiveMinimum`/`exclusiveMaximum` → numeric, the F22 rewrites),
  and every dialect MUST know the draft-06 and draft-07 meta-schemas, so a
  schema declaring an older draft validates instead of failing with "no schema
  with key or ref". With **no** `$schema`, the draft MUST be inferred from the
  keywords the schema uses: a 2020-12-only keyword (`prefixItems`,
  `$dynamicRef`, `$dynamicAnchor`) selects 2020-12, a 2019-09-only one
  (`$recursiveRef`, `$recursiveAnchor`) selects 2019-09, a keyword the two share
  (`unevaluatedProperties`/`Items`, `dependentRequired`, `dependentSchemas`,
  `minContains`/`maxContains`) selects 2020-12 — or 2019-09 when an `items` is
  an array (its tuple form) — and anything else selects draft-07. This ensures draft-specific keywords — 2020-12's `prefixItems` and
  `$dynamicRef`/`$dynamicAnchor`, and 2019-09/2020-12's `unevaluatedProperties`
  /`unevaluatedItems` — are enforced rather than silently ignored under a
  single draft-07 dialect (`strict: false` otherwise drops unknown keywords
  without error). Draft selection MUST be a pure, unit-testable function of
  the schema. (This applies to on-demand
  `jsonschema.validateFile`, workspace and CLI validation, schema tests (F29)
  and F16's sample-data self-check.)
- **F03-FR-18** A data document's own inline binding — a string-valued
  `$schema` property on the root object of its first instance (F10) — MUST be
  validated as if it were absent, so it is never an unexpected property and
  cannot fail a combinator branch (`oneOf`/`anyOf`/`if`–`then`), an
  `additionalProperties` subschema or a property count (`maxProperties`). The
  key MUST be removed from a copy of the instance *before* validation, not
  filtered from the errors after it, so that no error built from it — and no
  quick fix built from those errors (F21) — survives. This MUST hold in the
  editor and in workspace/CLI validation (F20, F27) alike. When the schema's
  root declares `$schema` in `properties` or lists it in `required`, the key
  MUST be kept and validated normally, so a schema that constrains the binding
  is still obeyed. Only that root key is exempt: other `$`-prefixed properties,
  `$schema` on a nested object, in a JSONL record or in a later document, are
  ordinary data. The JSON Schema spec reserves `$` keywords inside *schemas*,
  not instance data, where such keys are often real data (`$type`, `$oid`).

- **F03-FR-19** A schema's **external `$ref`s** (any reference not starting
  with `#`) MUST be resolved before validation: every document reachable
  through them MUST be loaded — at most 50, each once — and registered with Ajv
  under the URI the reference resolves to. A schema without an `$id` MUST
  resolve its relative references against its own location (its file, or the
  URL it was fetched from — for a cached copy, the original URL). When a
  document's `$id` and its location differ, the file beside it MUST be tried
  first (the common layout of a local schema declaring a public `$id`). The
  JSON Schema meta-schemas and targets the document defines itself through an
  embedded `$id` MUST NOT be loaded. Loading MUST follow the reader's rules:
  stored credentials with the stale-cache fallback for an on-demand run, the
  cache only for an automatic run (F03-FR-17) and in an untrusted workspace
  (F20-NFR-03), and the local disk only for the editor's schema test runner
  (F29). A target that cannot be loaded MUST NOT abort the run; when the schema
  then fails to compile, the error MUST name what could not be loaded. This
  MUST hold in the editor, the workspace sweep (F20) and the CLI (F27).
- **F03-FR-20** The `format` keyword MUST be **asserted** for the formats
  `ajv-formats` defines (`email`, `date-time`, `uri`, `uuid`, …), so a value
  that does not match its declared format is a validation error rather than
  accepted silently. An unknown format MUST be ignored without console output.
- **F03-FR-21** A YAML data file holding **several documents** (`---`
  separated) MUST be validated document by document, like JSONL records, with
  each error located inside its own document. Quick fixes (F21) MUST NOT be
  offered for such a file, since they edit by path from the top of the file.
- **F03-FR-22** The pipeline MUST compile a schema's regular expressions
  (`pattern`, `patternProperties`, `propertyNames` patterns) with a
  linear-time engine (RE2, via the pure-JS `re2js`), because a schema may be
  fetched from a remote URL and a crafted pattern must not be able to hang
  validation (ReDoS). ECMA-262 `\uXXXX` / `\u{X…}` escapes MUST be respelled
  for RE2 (`\x{X…}`) rather than treated as inexpressible, and each compiled
  pattern MUST be distinguishable to Ajv (which shares one compiled pattern
  between keywords whose testers stringify alike), so a schema with several
  patterns tests each value against its own. A pattern RE2 cannot express —
  lookaround, backreferences — MUST still compile on the native ECMA-262
  engine. When such a pattern nests quantifiers (star height above 1, the
  shape of exponential backtracking, as `safe-regex2` measures it) each match
  MUST run under a time budget and be stopped when it exceeds it; a stopped
  match counts as no match, and for a cooldown afterwards every budgeted
  pattern MUST answer "no match" without running, so neither a schema full of
  such patterns nor a document full of such values can hang validation. Such
  a pattern MUST NOT fail the schema's compilation: the star-height check is
  a heuristic, and real schemas (SchemaStore's `pyproject`, Expo, Bukkit)
  nest a quantifier behind a lookahead without being exponential.
- **F03-FR-23** Parsing a data file or a schema MUST ignore a leading
  byte-order mark. A file read from disk — by the CLI, the agent tools, the
  workspace sweep, an external `$ref` — keeps the BOM some Windows tools write,
  and `JSON.parse` rejects it; the editor already strips it from an open
  document, so the same file would otherwise validate in the editor and fail
  to parse everywhere else.

### Dialects and pattern semantics

- **F03-FR-24** When `$schema` names no standard draft, the pipeline MUST load
  that meta-schema through the F03-FR-19 loader, compile the schema under the
  draft the meta-schema itself declares, and treat keywords of vocabularies it
  does not implement as annotations. When the meta-schema cannot be loaded it
  MUST fall back to keyword inference (F03-FR-15) and say so once per schema,
  on a run that could have loaded it, not refuse to validate.
- **F03-FR-25** A pattern MUST mean what ECMA-262 says whichever engine runs
  it: before a pattern reaches RE2, `\s`, `\S` and `.` MUST be rewritten to
  their ECMA-262 sets (Unicode white space; any character but a line
  terminator), so a value matches identically on both engines.

### Diagnostics

- **F03-FR-08** Each AJV validation error MUST be mapped to a VS Code `Diagnostic`
  with the correct `range` (line and column), `message`, and `source` set to
  `"JSON Schema"`.
- **F03-FR-09** All diagnostics MUST be published to a dedicated
  `DiagnosticCollection` and cleared on the next validation run for the same file.
- **F03-FR-10** When validation passes with no errors the Problems panel MUST show
  zero diagnostics for the file and the extension MUST show a success notification.

### Error Handling

- **F03-FR-11** If the schema cannot be resolved (file not found, HTTP error,
  auth required) the extension MUST show an error message identifying the cause.
- **F03-FR-12** If the auth flow returns 401/403 the error message MUST offer a
  **Configure Auth** button that opens `jsonschema.configureSchemaAuth`.

### Toolbar

- **F03-FR-13** The **Validate** toolbar icon MUST appear only when
  `jsonschema.isJsonSchema` is `false` (i.e. for data files, not schema files).

## Acceptance Criteria

1. Opening `person-invalid.json` (a file that violates its schema) and running
   **Validate This File** produces one or more diagnostics in the Problems panel.
2. Opening `person-valid.json` and validating produces zero diagnostics and a
   success notification.
3. Validation works without an explicit binding when `$schema` is present inline.
4. A file bound inline by `$schema` to a schema with
   `additionalProperties: false` that does not declare `$schema` validates
   cleanly; a misspelt `$typ` beside it is still reported.

## History

- **2026-12-08** — F03-FR-24: the fallback notice comes only from a run that
  could have loaded the meta-schema; an automatic run, which reads remote
  documents from the cache only, no longer reports a cache miss (and no longer
  uses up the one notice a manual run would give).
- **2026-12-07** — F03-FR-24 implemented (#331). The custom `$schema` is
  dropped before compiling, so Ajv never refuses a meta-schema it cannot
  validate against; OpenAPI 3.1's dialect is recognised offline as 2020-12.
- **2026-12-05** — Added F03-FR-24 (planned, #331): custom meta-schemas and
  dialects.
- **2026-12-05** — Added F03-FR-25 (planned, #327): ECMA-262 meaning for `\s`
  and `.` on the linear-time engine.
- **2026-12-04** — Added F03-FR-19..21 and widened F03-FR-15. Before, a schema
  with any external `$ref` failed to compile ("can't resolve reference"), which
  included most SchemaStore schemas the catalog suggestion (F12-FR-12) now
  offers; draft-04/06 schemas failed with "no schema with key or ref"; `format`
  was never checked; a schema with no `$schema` using 2020-12 keywords had them
  silently ignored; and a multi-document YAML file could not be validated.

- **2026-11-19** — Added F03-FR-18: the inline `$schema` binding key is no
  longer an "unexpected property" under a closed schema. Before, binding a file
  inline to any schema with `additionalProperties: false` produced an error on
  the very line that binds it, and the only workaround was declaring `$schema`
  in every such schema. The first version filtered the binding's errors after
  validation; review showed the key still failed `oneOf` branches,
  `additionalProperties` subschemas and `maxProperties`, so it is now removed
  before validation instead.

- **2026-09-02** — Added F03-FR-17: opt-in re-validation on save
  (`jsonschema.validation.onSave`, default `off`). Automatic runs are silent and
  never fetch an uncached remote schema, so saving is never blocked on the
  network. This closes the live-validation gap for YAML, TOML, JSONL and
  authenticated schemas, which VS Code's own language servers leave open.
- **2026-12-05** — Added F03-FR-23: a leading byte-order mark is ignored when
  parsing data and schema text read from disk.
- **2026-12-05** — Amended F03-FR-22: every compiled pattern stringifies to
  its own source (a schema with more than one distinct pattern had each value
  tested against the first), and `\uXXXX` escapes are respelled for RE2 instead
  of forcing the native fallback. The fallback no longer refuses a pattern
  that nests quantifiers — that failed the whole schema for 7 of the 694
  SchemaStore-hosted schemas and for `pyproject` — and instead stops a match
  that outruns a time budget, which keeps the guarantee (no pattern can hang
  validation) without the false positives.
- **2026-12-04** — Added F03-FR-22: patterns run on RE2 (linear time) with a
  native fallback for lookaround/backreferences, closing the ReDoS path a
  remote schema opened (SonarQube S2631 on #319). The same day: the fallback
  refuses patterns with nested quantifiers, so it is not a way around RE2.
