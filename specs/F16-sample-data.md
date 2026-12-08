# F16 — Sample Data Generation

## Overview

The inverse of inference (F06): generate a valid example instance *from* a
schema. Useful for seeding test fixtures, trying out a schema right after
binding it, and understanding what a (possibly private) schema actually
describes. Generation is deterministic by default so repeated runs produce
stable fixtures suitable for committing.

## User Stories

- As a developer who just bound a schema, I want a valid starter document
  generated for me, so I don't hand-type boilerplate to satisfy `required`.
- As a tester, I want deterministic fixtures generated from the schema, so
  fixture diffs in code review only change when the schema changes.
- As a schema author, I want generation to fail loudly when my schema is
  unsatisfiable, because that's a bug in the schema.

## Functional Requirements

### Command

- **F16-FR-01** A command `jsonschema.generateSampleData` MUST be available
  when `jsonschema.isJsonSchema` is `true`, and MUST also be reachable from
  the **Bind Schema…** success notification ("Generate sample file?").
- **F16-FR-02** An output-format picker MUST offer **JSON** and **YAML**
  (extending to TOML when F11 lands); the result opens in a new untitled
  editor of that language.

### Generation Rules

- **F16-FR-03** Value selection MUST honour, in priority order: `const`,
  `examples[0]`, `default`, first `enum` entry, then a type-derived value.
- **F16-FR-04** Type-derived values MUST satisfy the subschema's constraints:
  string `minLength`/`maxLength`/`pattern` (best-effort for simple patterns)
  and common `format`s (`date-time`, `date`, `email`, `uri`, `uuid`); numeric
  `minimum`/`maximum`/`multipleOf`; array `minItems` (generate exactly
  `max(minItems, 1)` items); object `required` properties always, optional
  properties only when `minProperties` demands more.
- **F16-FR-05** Composition keywords: `allOf` subschemas are merged
  best-effort; for `oneOf`/`anyOf` the first branch that yields a valid value
  is used.
- **F16-FR-06** `$ref`s MUST resolve with the same semantics as F13 (local,
  relative, cached remote; uncached remote refs offer *Cache Schema Locally*).
- **F16-FR-07** Recursive schemas MUST be depth-capped (default 5); beyond the
  cap, optional branches are dropped and required recursive branches use the
  minimal terminating value. Generation MUST always terminate.
- **F16-FR-08** The generated instance MUST be validated against the schema
  with Ajv (the F03 pipeline) before being shown. If validation fails —
  unsatisfiable or unsupported schema — the command MUST show an error listing
  the failing keywords/paths instead of opening an invalid document.
- **F16-FR-09** Generation MUST be deterministic for a given schema (fixed
  seed); a "Regenerate with random values" variant MAY be offered.
- **F16-FR-10** Generation MUST support producing **N instances** in one run.
  When N > 1 the output MUST be offered as a JSON array or as JSONL (one
  instance per line), and every emitted instance MUST individually pass the
  F16-FR-08 validation gate — an instance that fails is dropped and the shortfall
  reported, never emitted. Deterministic generation (F16-FR-09) means repeated
  instances would be identical, so bulk output MUST vary each instance where the
  schema allows it (enum rotation, index-derived strings, numbers within
  declared bounds) rather than repeating one document N times.

- **F16-FR-11** Beyond F16-FR-04/05, generation MUST satisfy: numeric
  `exclusiveMinimum`/`exclusiveMaximum` (as numbers, and draft-04's boolean
  form qualifying `minimum`/`maximum`), combined with `multipleOf` and
  `integer`; `uniqueItems` (each item takes its own variant, so items differ);
  `contains`/`minContains` (the first items are generated from the `contains`
  subschema); `minProperties` beyond the declared properties, by adding
  undeclared properties when `additionalProperties` allows, named to match a
  `propertyNames` `pattern`; `if`/`then`, by generating against the base, the
  condition and its consequence together; `prefixItems` tuples; and `allOf`
  members that constrain the same property, which merge per property. A
  `pattern` MUST be sampled with a regex sampler covering literals, escapes
  (`\d`, `\w`, `\s`), `.`, character classes and ranges, non-capturing and
  capturing groups with alternation, and the quantifiers `?` `*` `+` `{n}`
  `{n,m}`; a sample the real regex rejects, or syntax outside that subset
  (lookaround, back-references), falls back to the pattern's literal prefix.
  The F16-FR-08 gate MUST validate with the schema's own draft (F03-FR-15).

### Recursion and containment

- **F16-FR-12** Past the depth cap (F16-FR-07), an array MUST stop growing —
  emitting `minItems` minimal items, none when that is zero — and an object's
  minimal value MUST still carry its `required` properties, each with its own
  minimal value, so a recursive schema whose recursive property is required
  ends in a valid instance.
- **F16-FR-13** For an array with `contains`, the items satisfying it MUST be
  placed after any `prefixItems` positions, and at least `minContains`
  (default 1) and at most `maxContains` of them MUST be produced.
- **F16-FR-17** A `oneOf`/`anyOf` branch MUST be merged with the sibling
  keywords of the schema that holds it, as `allOf` members are (F16-FR-05),
  and a branch MUST be chosen only when the merged schema yields a valid
  value: the keywords around a combinator are never dropped for the branch.
- **F16-FR-18** When `maxContains` is set, the items generated outside the
  `contains` ones (tuple positions and rest items) MUST be generated not to
  match `contains` where a non-matching value can be derived (`const`,
  `enum`, `type` and numeric bounds at least), so that no more than
  `maxContains` items match; where none can be derived, generation falls back
  to F16-FR-13 and the F16-FR-08 gate decides.

### Negative samples

- **F16-FR-14** Generation MUST offer a negative mode — an option of the
  command, and `jstk sample --invalid` — producing instances that each break
  exactly one constraint of an otherwise valid instance, labelled with the
  schema location and the keyword they break.
- **F16-FR-15** Each negative instance MUST be confirmed invalid by the
  F16-FR-08 gate, whose errors MUST name exactly the labelled keyword. A
  constraint that cannot be broken in isolation MUST be skipped and reported,
  never emitted under a wrong label. Output MUST be deterministic (F16-FR-09).
- **F16-FR-16** Negative instances MUST be exportable as the `invalid` list of
  an F29 test suite, each case's `errors` pre-filled with its labelled
  keyword.

## Non-Functional Requirements

- **F16-NFR-01** Generation MUST run in-process, no subprocess and no network
  beyond cached-ref reads.
- **F16-NFR-02** The generator MUST be a pure module with unit tests per rule
  above, plus a `fast-check` property test: for arbitrary schemas from a
  supported-keyword generator, the output validates or generation errors
  cleanly (never an invalid document, ≥ 80 % coverage, Article V).

## Out of Scope

- Guaranteed satisfaction of arbitrary `pattern`/`not`/complex `if-then-else`
  schemas — unsatisfied cases must fail loudly per F16-FR-08, never silently
  emit invalid data.

## Acceptance Criteria

1. Generating from a schema with `required: ["name"]`, a `format: "email"`
   field, and a `default` produces an untitled document that **Validate This
   File** confirms valid, using the `default` where declared.
2. Running the command twice on the same schema yields byte-identical output.
3. A recursive `person → children: person[]` schema generates and terminates.
4. A schema with `{ "type": "string", "minLength": 5, "maxLength": 2 }` shows
   an error naming the conflicting constraints; no editor opens.
5. YAML output parses as YAML and validates against the schema.

## Open Questions

- Q1 — Library (`json-schema-faker`) vs in-house generator: JSF is featureful
  but heavy and randomness-oriented; determinism and Ajv-checked output may be
  simpler in-house. Decide at plan time (Article II amendment if a dependency
  is added).

## Relation to Existing Specs

- Mirrors **F06** (inference) UX: command → new untitled editor.
- Reuses **F03** validation as the output gate, **F13** ref resolution
  semantics, **F08** cached remote refs.
- **S03**: depth caps guarantee termination; **S05**: no network, no
  telemetry.

## History

- **2026-12-07** — Added F16-FR-17 (planned, #353): a combinator branch is
  merged with the keywords around it. Before, the branch replaced them, the
  F16-FR-08 gate rejected the result and no sample was produced. Added
  F16-FR-18 (planned, #344): `maxContains` honoured exactly, rather than
  only by the gate.
- **2026-12-08** — F16-FR-15: an `enum` with no free value of its own type is
  reported as skipped (it was silently left out), and `jstk sample --invalid
  --json` exits with the data code when nothing was generated, as text output does.
- **2026-12-07** — F16-FR-14/15/16 implemented (#244): **Generate Sample
  Data** → *Invalid cases (schema test suite)*, `jstk sample --invalid` and the
  `jsonschema_sample` tool's `invalid` flag. Each case breaks one keyword of
  the valid sample and is kept only when every error the validator reports is
  for that keyword. Combinator subschemas, `contains`, `not`,
  `dependentRequired`, `propertyNames`, `unevaluated*` and `format` are
  reported as skipped.

- **2026-12-05** — Added F16-FR-12/13 (planned, #326): recursive schemas with
  required recursive properties, and `contains` beside
  `prefixItems`/`minContains`, which the F16-FR-08 gate rejected so no sample
  was produced. Found in the 0.24.0 pre-release review.
- **2026-12-05** — Added F16-FR-14/15/16 (planned, #244): negative-case
  generation, gated like valid samples and exportable as a test suite's
  `invalid` cases.
- **2026-12-04** — Added F16-FR-11: exclusive bounds, `uniqueItems`, simple
  `pattern`s, `minProperties`, `contains`, `if`/`then` and overlapping `allOf`
  members all failed the F16-FR-08 gate before, so no sample was produced.

- **2026-09-02** — Added F16-FR-10: bulk generation (N instances, as a JSON array or
  JSONL). Every instance passes the F16-FR-08 gate individually, and the
  generator varies enum/example/branch choices and steps scalars per instance so
  the output is N distinct documents rather than N copies of one — while staying
  deterministic for a given schema and count.
- **2026-11-17** — Out of Scope corrected: "Bulk generation" was still listed
  there although F16-FR-10 has specified it since 2026-09-02. Negative-case
  generation remains out of scope and is tracked in
  [#244](https://github.com/samdidos/vscode-json-schema-preview/issues/244).
