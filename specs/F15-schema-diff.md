# F15 — Schema Diff & Breaking-Change Detection

## Overview

Compare two versions of a schema and classify every change as **breaking**,
**non-breaking**, or **informational** for instance-document compatibility.
The default comparison is the working copy against the file's last committed
version (git HEAD); any file or remote URL can be chosen instead. Teams that
publish schemas to consumers get an answer to "can I ship this?" without
leaving the editor.

## User Stories

- As a schema owner, I want to see whether my edits break existing valid
  documents before I commit, so consumers don't get surprise validation
  failures.
- As a reviewer, I want a categorised change list (not a raw text diff) when a
  schema PR lands, so I can judge compatibility at a glance.
- As a platform engineer, I want to diff my local schema against the published
  registry copy (behind auth), so I know what the next release will change.

## Functional Requirements

### Command and Targets

- **F15-FR-01** A command `jsonschema.diffSchema` MUST be available when
  `jsonschema.isJsonSchema` is `true`.
- **F15-FR-02** The baseline picker MUST offer, in order: **Git HEAD** (only
  when the file is inside a git repository and has a committed version),
  **Workspace file…**, and **Remote URL…** (fetched via F07 auth and the
  standard timeout).
- **F15-FR-03** Git access MUST use the built-in `vscode.git` extension API
  (no shelling out to `git`), degrading gracefully (option hidden) when the
  extension or repository is unavailable.

### Change Classification

- **F15-FR-04** The comparator MUST walk both schemas structurally (order- and
  formatting-insensitive; key order and whitespace changes are not changes).
- **F15-FR-05** At minimum these changes MUST be classified **breaking** (an
  instance valid before can become invalid): property removed while
  `additionalProperties` is/becomes `false`; a name added to `required`; a
  type removed from `type`; an `enum`/`const` value removed or narrowed;
  numeric/string/array constraints tightened (`minimum` raised, `maxLength`
  lowered, etc.); `additionalProperties`/`additionalItems` changed from
  permissive to restrictive; a new `oneOf`/`allOf` branch that restricts
  previously valid instances (heuristic: any added `allOf` entry is breaking).
- **F15-FR-06** At minimum these changes MUST be classified **non-breaking**:
  optional property added; a name removed from `required`; constraints
  relaxed; `enum` values added; type added to a `type` array.
- **F15-FR-12** A **local `$ref`** (`#…`) MUST be compared through what it
  points at: when either side is a pure `$ref` (nothing beside it but
  annotations) and the two differ, or when a `$ref` beside other keywords
  changes, both targets MUST be resolved in their own document and compared,
  with a cycle guard. Extracting a subschema to `$defs` (F30) is therefore not
  a change, and retargeting a reference is classified by how the targets
  differ. A `$ref` change that cannot be resolved this way (external,
  unresolvable) MUST be **unclassified**. A `$defs`/`definitions` entry added
  MUST be **informational**; one removed MUST be **informational**, or
  **breaking** when the new schema still references it.
- **F15-FR-13** An **absent** keyword is unconstrained, so introducing one is
  breaking and dropping one is non-breaking: `type`, `enum`, `const`, `anyOf`
  and `oneOf` added MUST be **breaking**, removed **non-breaking**; a new
  `dependentRequired`/`dependentSchemas`/`dependencies` entry (or a name added
  to one) MUST be **breaking**, a removed one **non-breaking**, and a changed
  dependent schema compared like any schema. `integer` → `number` MUST be
  **non-breaking** (every integer is a number). A new `patternProperties`
  entry and a new `oneOf` branch (which can overlap an existing one) MUST be
  **unclassified**; a `patternProperties` entry removed from a closed object
  MUST be **breaking**.
- **F15-FR-07** Changes to `title`, `description`, `examples`, `default`,
  `$comment`, and unknown/extension keywords MUST be classified
  **informational**.
- **F15-FR-08** A change the classifier cannot reason about MUST be reported
  as **unclassified** — never silently dropped.

### Reporting

- **F15-FR-09** Results MUST be presented as a grouped, text-first report
  (breaking → non-breaking → informational → unclassified), each entry naming
  the JSON Pointer path, the change, and old → new values. The report opens in
  a read-only editor or webview; if a webview is used it MUST follow all S01
  rules and S06 semantics (headings, no colour-only severity cues).
- **F15-FR-10** A one-line summary notification MUST state the counts (e.g.
  "2 breaking, 5 non-breaking changes") with a button to open the report.
- **F15-FR-11** When the two versions are structurally identical the command
  MUST say so and MUST NOT open an empty report.

### Deep comparison

- **F15-FR-14** Diff MUST offer an opt-in deep mode — a `jsonschema.diff.deep`
  setting for the command and the compatibility CodeLens, and `--deep` for
  `jstk diff` — in which the external `$ref` targets of both sides are
  resolved through the F14 resolver before comparing, so a change inside a
  referenced document is classified where it is referenced, as F15-FR-12 does
  for a local `$ref`.
- **F15-FR-15** In deep mode, a reference that cannot be resolved on either
  side MUST be reported as an unclassified change naming the reference, never
  as unchanged. Remote references MUST follow the same cache and network rules
  as bundling (F14).

## Non-Functional Requirements

- **F15-NFR-01** Comparison MUST run in-process; 500 KB schemas SHOULD
  compare in under 1 s.
- **F15-NFR-02** The classifier MUST be a pure module (no `vscode` imports)
  with table-driven unit tests per rule in F15-FR-05/06/07 (≥ 80 % coverage,
  Article V). Property-based tests with `fast-check` are RECOMMENDED (e.g.
  "classifier never throws on arbitrary JSON pairs").

## Out of Scope

- Full semantic equivalence/subsumption checking (undecidable in general) —
  classification is rule-based and conservative, hence **unclassified**.
- CI enforcement — pairs with the long-term companion-CLI idea.

## Acceptance Criteria

1. Adding a property name to `required` and running the diff against Git HEAD
   reports one **breaking** change at the correct pointer path.
2. Adding an optional property reports **non-breaking**; editing a
   `description` reports **informational**.
3. Reformatting the file (whitespace/key order only) reports "no structural
   changes".
4. Diffing against a private remote URL uses stored credentials; 401 surfaces
   the *Configure Auth* offer.
5. Every entry in the report names a JSON Pointer path and old → new values,
   and severity is conveyed by text labels, not colour alone.

## Open Questions

- Q1 — Report surface: read-only virtual document (plain text/Markdown, zero
  webview risk) vs. webview (richer layout). Leaning virtual document for v1.

## Relation to Existing Specs

- Reuses **F07** (auth) for remote baselines.
- Complements **F14** — bundle-then-diff enables deep multi-file comparison.
- **S01/S06** govern the report surface; **S05**: schema contents never leave
  the machine except the user-chosen baseline fetch.

## History

- **2026-12-08** — F15-FR-14: a referenced file keyed differently on each side
  (the bundler suffixes a clashing name in the order it meets refs) is paired
  by its origin, not reported as one document removed and another added.
- **2026-12-07** — F15-FR-14/15 implemented (#249): `jsonschema.diff.deep`,
  `jstk diff --deep` and the `jsonschema_diff` tool's `deep` flag bundle each
  side's external references (F14) before the comparison. A Git HEAD baseline
  reads its references at HEAD, and the CodeLens reads remote ones from the
  cache only. Entries inside an embedded document name it; an unresolvable
  reference stays as written and is reported once per side as unclassified.

- **2026-12-05** — Added F15-FR-14/15 (planned, #249): an opt-in deep diff
  that resolves external `$ref` targets before comparing, so a breaking change
  inside a referenced file is no longer invisible.
- **2026-12-04** — Added F15-FR-12/13. Before, adding `enum`, `type`, `anyOf`
  or `oneOf` where there was none was classified non-breaking, a new
  `dependentRequired` informational, and a retargeted `$ref` informational —
  all passing the compatibility gate (F26). `integer` → `number` and
  extracting a subschema to `$defs` were reported as breaking.
