// F10 / F11-FR-16/17 — the text edits that write or remove an inline `$schema`
// binding in JSON, YAML and TOML documents. Pure and `vscode`-free: each
// function takes text and returns jsonc-parser-style {offset, length, content}
// edits (or why it refused), which the binding manager then applies.
import { modify, parseTree, type Edit as JsoncEdit, type FormattingOptions } from 'jsonc-parser';
import { inlineSchemaReference, yamlHasSyntaxErrors, tryParseToml } from './inlineSchema';

/** An inline-binding edit, or why it was refused (F10-FR-17). */
export type InlineEditResult = JsoncEdit | { error: string };

const INLINE_SYNTAX_ERROR =
  'Cannot edit the inline $schema binding: fix the syntax errors in this file first.';
const DIRECTIVE_WHITESPACE_ERROR =
  'A yaml-language-server directive ends at the first space, so it cannot hold this path. '
  + 'Remove the inline binding and add it again, or use a path without spaces.';
const TOML_NON_STRING_ERROR =
  'The root "$schema" key is not a string. Fix or remove it, then bind again.';

/** Escapes a value for embedding in a TOML basic string ("..."). TOML basic
 *  strings share JSON's core escape sequences (`\\`, `\"`, `\uXXXX`-escaped
 *  control characters), so this reuses JSON's escaper instead of hand-rolling
 *  a second one — important because an un-escaped Windows path's backslashes
 *  (e.g. `C:\Users\...`) would otherwise be read back as TOML escape
 *  sequences, and an invalid one (`\U` not followed by 8 hex digits) makes
 *  the whole file fail to parse (F11-FR-16). */
function escapeTomlBasicString(value: string): string {
  return JSON.stringify(value).slice(1, -1);
}

/** Result of computing the edits to insert/replace an inline JSON `$schema`. */
export type JsonInlineWriteResult = { edits: JsoncEdit[] } | { error: string };

/**
 * Computes the edits needed to insert (as the first key) or replace the
 * JSON/JSONC `"$schema"` property. Returns an `error` instead when the root
 * of the document is not a JSON object (F10-FR-06).
 */
export function computeJsonSchemaInsertEdits(
  text: string,
  schemaRef: string,
  formattingOptions: FormattingOptions
): JsonInlineWriteResult {
  const tree = parseTree(text);
  if (!tree || tree.type !== 'object') {
    return { error: 'The active file must contain a JSON object at the root to add an inline $schema.' };
  }
  const edits = modify(text, ['$schema'], schemaRef, {
    formattingOptions,
    getInsertionIndex: () => 0,
  });
  return { edits };
}

/**
 * Computes the edits needed to remove the JSON/JSONC `"$schema"` property.
 * jsonc-parser's `modify()` also removes the now-dangling comma either side
 * of the property (F10-FR-11). Returns an empty array when there is nothing
 * to remove.
 */
export function computeJsonSchemaRemoveEdits(
  text: string,
  formattingOptions: FormattingOptions
): JsoncEdit[] {
  const tree = parseTree(text);
  if (!tree || tree.type !== 'object') {return [];}
  return modify(text, ['$schema'], undefined, { formattingOptions });
}

/**
 * Computes the single edit needed to write an inline YAML schema reference,
 * following the priority order in F10-FR-09: update an existing directive or
 * plain key in place; otherwise insert a fresh first line, choosing the
 * directive form when the redhat.vscode-yaml extension is installed and a
 * plain `$schema:` key otherwise (or when the path has whitespace, which a
 * directive cannot hold). Returns an error instead of an edit when the YAML
 * has syntax errors: offsets from a partly parsed document could corrupt it
 * or add a duplicate `$schema` line (F10-FR-17).
 */
export function computeYamlSchemaUpsertEdit(
  text: string,
  schemaRef: string,
  yamlExtensionInstalled: boolean
): InlineEditResult {
  if (yamlHasSyntaxErrors(text)) { return { error: INLINE_SYNTAX_ERROR }; }
  const whitespace = /\s/.test(schemaRef);
  const existing = inlineSchemaReference(text, 'yaml', true);
  if (existing) {
    // The directive form is kept (F10-FR-16), but it cannot carry whitespace.
    if (existing.directive && whitespace) { return { error: DIRECTIVE_WHITESPACE_ERROR }; }
    const quoted = !existing.directive && (existing.flow || /^["']/.test(text.slice(existing.start))
      || /[\r\n#]/.test(schemaRef));
    const trailingBreak = /\r?\n$/.exec(text.slice(existing.start, existing.end))?.[0] ?? '';
    return { offset: existing.start, length: existing.end - existing.start,
      content: (quoted ? JSON.stringify(schemaRef) : schemaRef) + trailingBreak };
  }
  const line = yamlExtensionInstalled && !whitespace
    ? `# yaml-language-server: $schema=${schemaRef}\n`
    : `$schema: ${schemaRef}\n`;
  return { offset: 0, length: 0, content: line };
}

/**
 * Computes the edit needed to remove an inline YAML schema reference —
 * either the whole directive-comment line or the whole `$schema:` key line,
 * including its trailing newline. Returns undefined when neither form is
 * present (F10-FR-10), or an error when the YAML has syntax errors (F10-FR-17).
 */
export function computeYamlSchemaRemoveEdit(text: string): InlineEditResult | undefined {
  if (yamlHasSyntaxErrors(text)) { return { error: INLINE_SYNTAX_ERROR }; }
  const existing = inlineSchemaReference(text, 'yaml');
  if (!existing) { return undefined; }
  if (existing.flow) {
    let start = existing.keyStart ?? existing.start;
    let end = existing.end;
    const after = /^(?:\s|#[^\r\n]*\r?\n)*,/.exec(text.slice(end));
    const before = /,(?:\s|#[^\r\n]*(?:\r?\n|$))*$/.exec(text.slice(0, start));
    let content = '';
    if (after) { end += after[0].length; }
    else if (before) {
      start -= before[0].length;
      // Keep comments and whitespace after the previous pair's comma.
      content = before[0].slice(1);
    }
    return { offset: start, length: end - start, content };
  }
  return removeBindingLine(text, existing.keyStart ?? existing.start, existing.end);
}

// ---------------------------------------------------------------------------
// Inline binding — TOML (F11-FR-16/17)
//
// TOML has no built-in schema-binding mechanism, so the inline `"$schema"` key
// is the sole binding form. `$` is not a bare-key character, so the key is
// written in the quoted-key form: `"$schema" = "<ref>"`.
// ---------------------------------------------------------------------------

/**
 * Computes the single edit needed to write an inline TOML schema reference:
 * replace an existing `"$schema" = "<ref>"` value in place, or insert a fresh
 * `"$schema" = "<ref>"` line before the first non-comment, non-blank line so it
 * sits above any `[table]` header (TOML requires top-level keys to precede
 * table sections). (F11-FR-16) Returns an error instead when the TOML does not
 * parse, or its root `"$schema"` is not a string value, rather than risk a
 * duplicate key (F10-FR-17).
 */
export function computeTomlSchemaUpsertEdit(text: string, schemaRef: string): InlineEditResult {
  const parsed = tryParseToml(text);
  if (!parsed) { return { error: INLINE_SYNTAX_ERROR }; }
  const escapedRef = escapeTomlBasicString(schemaRef);
  const existing = inlineSchemaReference(text, 'toml');
  if (existing) {
    return { offset: existing.start, length: existing.end - existing.start,
      content: `"${escapedRef}"` };
  }
  // Not a locatable string, yet the root table has one: inserting would
  // duplicate the key (e.g. `"$schema" = 42` or `"$schema".x = 1`).
  if (parsed.$schema !== undefined) { return { error: TOML_NON_STRING_ERROR }; }

  // Find the first line that is neither blank nor a `#` comment.
  const lines = text.split('\n');
  let offset = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed !== '' && !trimmed.startsWith('#')) { break; }
    offset += line.length + 1; // + newline
  }
  if (offset > text.length) { offset = text.length; }
  return { offset, length: 0, content: `"$schema" = "${escapedRef}"\n` };
}

/**
 * Computes the edit needed to remove an inline TOML schema reference — the whole
 * `"$schema" = "..."` line including its trailing newline. Returns undefined
 * when no such line is present (F11-FR-17), or an error when the TOML does not
 * parse (F10-FR-17).
 */
export function computeTomlSchemaRemoveEdit(text: string): InlineEditResult | undefined {
  if (!tryParseToml(text)) { return { error: INLINE_SYNTAX_ERROR }; }
  const statement = inlineSchemaReference(text, 'toml')?.statement;
  return statement ? { offset: statement.start, length: statement.end - statement.start, content: '' } : undefined;
}

/** Remove the binding statement, including multiline values and a final comment. */
function removeBindingLine(text: string, keyStart: number, valueEnd: number): JsoncEdit {
  const start = text.lastIndexOf('\n', keyStart - 1) + 1;
  const newline = text[valueEnd - 1] === '\n' ? valueEnd - 1 : text.indexOf('\n', valueEnd);
  const end = newline < 0 ? text.length : newline + 1;
  return { offset: start, length: end - start, content: '' };
}
