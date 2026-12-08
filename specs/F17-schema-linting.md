# F17 — Schema Linting

## Overview

Quality diagnostics for schema files themselves (the extension already
validates *data* files in F03 — this lints the *schema*). Rules catch the
gaps that make schemas hard to consume as team contracts: missing
descriptions, unpinned drafts, misspelled keywords, permissive objects.
Diagnostics are in-process, debounced, and conservative by default (hints, not
warnings) so the feature informs without nagging.

## User Stories

- As a schema author, I want to be told which properties lack `description`s,
  so the rendered documentation (F01) is actually useful to readers.
- As a team lead, I want misspelled keywords (`requird`, `additionaProperties`)
  flagged, because JSON Schema silently ignores unknown keywords and the
  mistake ships.
- As a maintainer, I want to tune or disable individual rules per workspace.

## Functional Requirements

### Activation and Lifecycle

- **F17-FR-01** Linting MUST apply only to schema files, in `json`, `jsonc`,
  `yaml`, and `yml` documents. A document counts as a schema file when it is
  detected by F01-FR-02 (a `$schema` declaration) **or** its filename matches
  the `*.schema.{json,jsonc,yaml,yml}` convention. The filename fallback is
  required so `require-schema-declaration` (F17-FR-05) can fire on a
  schema-named file that is *missing* its `$schema` — which F01-FR-02 alone
  could never surface.
- **F17-FR-02** Diagnostics MUST refresh on open and on change (debounced,
  reusing the F02 debounce configuration pattern) and MUST be cleared when the
  document closes or stops being a schema.
- **F17-FR-03** A setting `jsonschema.lint.enabled` (default `true`) MUST
  gate the whole feature; `jsonschema.lint.rules` (object of
  `ruleId → "off" | "hint" | "info" | "warning" | "error"`) MUST override
  individual rule severities.

### Rules (initial set)

Each rule has a stable ID, reported as the diagnostic `code`. Default
severities in parentheses.

- **F17-FR-04** `no-unknown-keywords` (warning): a key that is not a valid
  keyword of the declared draft — nor inside `properties`/`$defs`/other
  keyword-value positions — MUST be flagged; the message SHOULD suggest the
  nearest known keyword for likely typos (edit distance 1–2).
- **F17-FR-05** `require-schema-declaration` (info): the root MUST declare
  `$schema`; when absent the diagnostic offers context on why drafts matter.
- **F17-FR-06** `require-root-id` (hint): the root SHOULD declare `$id` when
  the schema is referenced by other files.
- **F17-FR-07** `require-descriptions` (hint): the root and every named
  property SHOULD carry a non-empty `description` (or `title` at root).
- **F17-FR-08** `explicit-additional-properties` (hint): object subschemas
  with `properties` SHOULD state `additionalProperties` explicitly.
- **F17-FR-09** `no-duplicate-enum` (warning): `enum` arrays MUST NOT contain
  duplicate values (deep equality).
- **F17-FR-10** `no-empty-required` (warning): `required` MUST NOT list names
  absent from `properties` when `additionalProperties` is `false`. A name that
  `required-declared` (F17-FR-18) already reports MUST NOT be reported twice.
- **F17-FR-11** Every diagnostic MUST carry the precise source range of the
  offending key/value (via `jsonc-parser` / YAML AST node positions), the rule
  ID as `code`, and severity per configuration.
- **F17-FR-13** `valid-examples` (warning): every entry of an `examples` array
  MUST validate against the subschema that declares it. This is among the most
  common real defects in a schema — an example that contradicts the contract it
  illustrates — and no editor checks it today, because the built-in JSON
  language server validates documents against schemas, never a schema's own
  annotations against itself. The finding MUST be positioned on the offending
  example entry and MUST name the failing keyword.
- **F17-FR-14** `valid-default` (warning): a `default` value MUST validate
  against the subschema that declares it, positioned on the value. A `default`
  a consumer cannot legally use is a latent bug in every generated form, client
  and fixture built from the schema.
- **F17-FR-15** Both rules MUST evaluate the *local* subschema only: a subschema
  carrying a `$ref` MUST be skipped rather than reported, so an unresolved
  reference never produces a false positive.

- **F17-FR-16** `valid-schema` (warning): the schema MUST validate against its
  own draft's meta-schema (the dialect F03-FR-15 selects). A keyword whose
  *value* is wrong — a misspelt type name, a duplicated `required` entry, a
  bound written as a string — MUST be reported once per offending location, on
  that value, with the most specific message the meta-schema validation gave
  and, for an enumerated value, the allowed values. Draft-04 schemas are not
  checked (no draft-04 meta-schema is bundled).

### Quick Fixes

- **F17-FR-12** Code actions MUST be offered for: inserting a `$schema`
  declaration (QuickPick of drafts, 2020-12 first), inserting
  `"additionalProperties": false`, and de-duplicating an `enum`. Rules without
  a safe mechanical fix MUST NOT offer one.

### Correctness rules

- **F17-FR-17** A rule `no-unresolved-ref` (default severity warning) MUST
  report a local `$ref` — a `#/…` pointer or a `#name` anchor — that has no
  target in the document, and a relative file `$ref` whose file does not
  exist, positioned on the `$ref` value. Remote references MUST NOT be fetched
  for this rule, and a file the rule is not allowed to read (outside the roots
  an agent tool is confined to, F33-FR-20) MUST NOT be reported as missing.
- **F17-FR-18** A rule `required-declared` MUST report each `required` name
  that no `properties` entry declares and no `patternProperties` pattern
  matches, at error severity when `additionalProperties` is `false` (no
  document can then be valid) and warning otherwise, with a quick fix renaming
  it to the nearest declared property when one is within the F21 near-miss
  distance. It MUST NOT report a node combined with `allOf`, `anyOf`, `oneOf`,
  `$ref` or `if`, whose subschemas may declare the name, nor a subschema in an
  applicator position (`allOf`/`anyOf`/`oneOf`/`not`/`if`/`then`/`else`/
  `dependentSchemas`/`dependencies`), whose parent may, nor a node that
  declares none of `properties`, `patternProperties` and
  `additionalProperties`.
- **F17-FR-19** A rule `keyword-applies-to-type` (default severity warning)
  MUST report a keyword that applies to none of the instance types the node's
  `type` allows — `minimum` beside `"type": "string"`, `minLength` beside
  `"type": "number"`, `properties` beside `"type": "array"` — naming the
  keyword and the type. A node without `type` MUST NOT be reported.
- **F17-FR-20** A rule `no-contradiction` (default severity warning) MUST
  report bounds that exclude every value — `minimum` above `maximum` (or equal
  to it with an exclusive bound), `minLength` above `maxLength`, `minItems`
  above `maxItems`, `minProperties` above `maxProperties`, `minContains` above
  `maxContains` — and an `enum` or `const` value that the sibling `type`
  rejects.

### YAML sources

- **F17-FR-21** Lint code actions (F17-FR-12) MUST apply to YAML schema
  sources, keeping comments, block or flow style and indentation.

### Custom dialects

- **F17-FR-22** `no-unknown-keywords` MUST NOT report a keyword that the
  schema's custom meta-schema (F03-FR-24) declares.

## Non-Functional Requirements

- **F17-NFR-01** Linting MUST run in-process; a 500 KB schema SHOULD lint in
  under 200 ms. Rule evaluation MUST share one parse per document version.
- **F17-NFR-02** Each rule MUST be a pure function over the parsed AST with
  its own unit-test suite (positive, negative, and edge fixtures; ≥ 80 %
  coverage, Article V).
- **F17-NFR-03** Diagnostics MUST use a dedicated `DiagnosticCollection`
  (source: `json-schema-lint`) so they never mix with F03 data-validation
  diagnostics.

## Out of Scope

- Custom user-defined rules / Spectral ruleset compatibility (evaluate once
  the built-in set proves out) — tracked in
  [#245](https://github.com/samdidos/vscode-json-schema-preview/issues/245).
- Auto-fix-on-save.
- Linting data files (F03's domain) or non-schema JSON.

## Acceptance Criteria

1. Opening a schema with `"requird": ["name"]` shows a warning suggesting
   `required`, positioned on the misspelled key.
2. A root without `$schema` shows an info diagnostic; its quick fix inserts a
   draft declaration chosen from a QuickPick.
3. Setting `jsonschema.lint.rules: { "require-descriptions": "off" }` removes
   those hints without affecting other rules.
4. `"enum": [1, 1, 2]` shows a warning; the quick fix leaves `[1, 2]`.
5. Diagnostics disappear when the `$schema` key is removed and the file stops
   being detected as a schema.

## Open Questions

- Q1 — Keyword tables per draft (04/06/07/2019-09/2020-12): maintain in-house
  constants vs. derive from Ajv's vocabularies. Leaning in-house constants
  (small, testable, no new dependency).

## Relation to Existing Specs

- Complements **F03** (data validation) — separate diagnostic source
  (F17-NFR-03).
- Reuses **F01-FR-02** schema detection and the **F02** debounce pattern.
- **S03**: debounced, in-process, single parse per version; **S06**: severity
  is conveyed by VS Code's standard diagnostic UI (not colour alone).

## History

- **2026-12-08** — F17-FR-17: a referenced file is reported missing only when
  it does not exist; one the reader refuses (an MCP root boundary) is not.
- **2026-12-07** — F17-FR-17..20 implemented (#329). `jsonschema.lint.rules`
  accepts `error` (F17-FR-03), the default severity of `required-declared` on
  a closed object; `no-empty-required` no longer repeats a name
  `required-declared` reports (F17-FR-10); F17-FR-18 also stays silent in
  applicator positions and on nodes that declare no properties, where the
  parent schema usually declares the name (`then: { required: [...] }`).
- **2026-12-07** — F17-FR-22 implemented (#331): the declared keywords are the
  meta-schema's `properties` and those of the meta-schemas it extends, read
  from disk or the cache in the editor and from local files only in the CLI.
- **2026-12-05** — Added F17-FR-17..20 (planned, #329): rules for schemas that
  pass their meta-schema but cannot be what the author meant — unresolved
  references, undeclared `required` names, inert keywords and contradictory
  bounds.
- **2026-12-05** — Added F17-FR-21 (planned, #242): lint quick fixes on YAML
  schemas.
- **2026-12-05** — Added F17-FR-22 (planned, #331): custom vocabularies are
  not unknown keywords.
- **2026-12-04** — Added F17-FR-16: `valid-schema`. Before, `"type": "strnig"`
  or `required: [a, a]` passed lint, and validation then ignored or misread
  them.

- **2026-09-02** — Added F17-FR-13/14/15: `valid-examples` and `valid-default`,
  which check a schema's own annotations against the subschema that declares
  them. Nothing else looks for this: language servers validate documents against
  schemas, never a schema's examples against itself. Both skip a subschema
  carrying a `$ref`, so an unresolved reference cannot produce a false positive.
