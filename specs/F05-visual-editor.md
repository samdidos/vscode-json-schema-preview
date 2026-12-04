# F05 — Visual Form-Based Schema Editor

## Overview

The extension provides a webview panel that renders a json-editor form for the
most common JSON Schema keywords. Users can edit schema properties visually and
save back to the source file without touching raw JSON.

## User Stories

- As a non-developer, I want to edit a schema using form fields instead of raw JSON.
- As a developer, I want a quick way to adjust `required`, `description`, and enum
  values without navigating deep JSON structures.

## Functional Requirements

### Opening

- **F05-FR-01** The command `jsonschema.edit` MUST open the visual editor panel
  in `ViewColumn.Two`.
- **F05-FR-02** The toolbar **Edit** icon (pencil) MUST be visible only when
  `jsonschema.isJsonSchema` is `true`.
- **F05-FR-03** The panel title MUST indicate the schema filename being edited.

### Form Rendering

- **F05-FR-04** The panel MUST render a `json-editor` form pre-populated with
  the current content of the schema file.
- **F05-FR-05** The form MUST cover at minimum: `title`, `description`, `type`,
  `properties`, `required`, `enum`, and numeric constraints (`minimum`, `maximum`).

### Save

- **F05-FR-06** A **Save** button MUST be visible in a sticky bar at the bottom
  of the form.
- **F05-FR-07** Clicking Save MUST write the form's current value back to the
  source schema file, as an ordinary, undoable edit of its document followed
  by a save — never by writing the file behind the editor's back, which would
  discard unsaved changes made in the text editor. Because it is a normal
  document edit, it works in untrusted workspaces like any other editing.
- **F05-FR-08** After a successful save the preview panel for the same file
  (if open) MUST refresh.

### Faithful round trip

- **F05-FR-10** The form MUST only be given values the curated meta-schema can
  represent. A value of any other shape — a list of types, non-string `enum`
  members or `default`, a schema-valued `additionalProperties`, a boolean
  `exclusiveMinimum` — MUST be held back from the form and written back
  unchanged on save (json-editor would otherwise coerce it: `["string",
  "null"]` → `"string"`, `[1, 2]` → `["1", "2"]`), unless the user removed
  the object that contained it. The panel MUST say how many values it holds
  back.
- **F05-FR-11** Save MUST change only the keys whose values differ from what
  the form loaded; the rest of the file keeps its formatting, key order and
  comments (JSONC and YAML). The form MUST load the document as the editor
  holds it, unsaved changes included, and JSON with comments MUST open.
- **F05-FR-12** Reopening the editor for a file whose panel is already open
  MUST reload the form from the file unless the form has unsaved edits, which
  are kept.

### Security

- **F05-FR-09** All webview scripts MUST be gated with a nonce-based CSP
  (see S01).

## Acceptance Criteria

1. Opening `person.schema.json` and clicking the Edit (pencil) icon shows a form
   with fields for `title`, `description`, and the schema's properties.
2. Changing the `title` field and clicking Save updates the file on disk.

## History

- **2026-12-04** — F05-FR-07 now saves through the document; added
  F05-FR-10..12. Saving an untouched form rewrote `type: ["string", "null"]`
  as `"string"`, numeric enums as strings and a schema-valued
  `additionalProperties` as `true`, reformatted the whole file, and overwrote
  unsaved text-editor changes.
