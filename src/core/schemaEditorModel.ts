// F05 — the visual editor's data model (pure, VS Code-free).
//
// The form is driven by a curated meta-schema (`SCHEMA_META`) that covers the
// common keywords with simple shapes: `type` is one string, `enum` holds
// strings, `default` is a string, `additionalProperties` is a boolean. Handed a
// value of any other shape, json-editor coerces it — `["string","null"]`
// becomes `"string"`, `[1, 2]` becomes `["1","2"]`, a schema-valued
// `additionalProperties` becomes `true` — and Save would write the coerced
// value back. So the form is only ever given what it can show faithfully:
//
// 1. `splitForForm` lifts every value the meta-schema cannot represent out of
//    the form's starting value and keeps it aside, untouched (F05-FR-10).
// 2. On save, `restoreHeld` puts those values back, and `schemaChanges` lists
//    the keys that actually differ from what was loaded.
// 3. `applySchemaChanges` edits only those keys in the document's text, so
//    formatting, key order, JSONC and YAML comments survive (F05-FR-11).

import {
  modify, applyEdits, parse as parseJsonc, parseTree, findNodeAtLocation, type ParseError,
} from 'jsonc-parser';
import * as YAML from 'yaml';
import { isObject } from './schemaPointer';

/** The subset of JSON Schema the curated meta-schema itself uses. */
export interface MetaNode {
  type?: 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array';
  enum?: unknown[];
  items?: MetaNode;
  properties?: Record<string, MetaNode>;
  additionalProperties?: MetaNode;
  [annotation: string]: unknown;
}

/** A value lifted out of the form, by its path in the schema. */
export interface HeldValue { path: string[]; value: unknown; }

/** One key whose value differs between two schemas; `value` undefined = removed. */
export interface SchemaChange { path: string[]; value: unknown; }

// ---------------------------------------------------------------------------
// Curated JSON Schema meta-schema used to drive the editor form.
// Covers the most common keywords without recursive self-reference,
// so json-editor can render a clean, finite form.
// ---------------------------------------------------------------------------
export const SCHEMA_META: MetaNode = {
  title: 'JSON Schema',
  type: 'object',
  properties: {
    $schema: { type: 'string', title: '$schema', description: 'Schema version URI' },
    $id:     { type: 'string', title: '$id',     description: 'Unique identifier for this schema' },
    title:   { type: 'string', title: 'Title',   description: 'Human-readable label' },
    description: {
      type: 'string', title: 'Description', description: 'Detailed explanation of this schema',
      format: 'textarea',
    },
    type: {
      title: 'Type', description: 'Allowed data type(s)',
      type: 'string',
      enum: ['string', 'number', 'integer', 'boolean', 'object', 'array', 'null'],
    },
    // --- string constraints ---
    minLength: { type: 'integer', title: 'minLength', minimum: 0 },
    maxLength: { type: 'integer', title: 'maxLength', minimum: 0 },
    pattern:   { type: 'string',  title: 'pattern',   description: 'Regular expression the value must match' },
    format:    { type: 'string',  title: 'format',    description: 'Semantic format (e.g. email, date, uri)' },
    // --- number constraints ---
    minimum:          { type: 'number',  title: 'minimum' },
    maximum:          { type: 'number',  title: 'maximum' },
    exclusiveMinimum: { type: 'number',  title: 'exclusiveMinimum' },
    exclusiveMaximum: { type: 'number',  title: 'exclusiveMaximum' },
    multipleOf:       { type: 'number',  title: 'multipleOf', exclusiveMinimum: 0 },
    // --- object constraints ---
    required: {
      title: 'required', description: 'Names of required properties',
      type: 'array', items: { type: 'string', title: 'property name' },
    },
    additionalProperties: {
      title: 'additionalProperties',
      description: 'Whether extra properties are allowed (false = no)',
      type: 'boolean',
    },
    minProperties: { type: 'integer', title: 'minProperties', minimum: 0 },
    maxProperties: { type: 'integer', title: 'maxProperties', minimum: 0 },
    // --- array constraints ---
    minItems:    { type: 'integer', title: 'minItems',    minimum: 0 },
    maxItems:    { type: 'integer', title: 'maxItems',    minimum: 0 },
    uniqueItems: { type: 'boolean', title: 'uniqueItems' },
    // --- value constraints ---
    enum: {
      title: 'enum', description: 'Exhaustive list of allowed values',
      type: 'array', items: { type: 'string', title: 'value' },
    },
    default: { type: 'string', title: 'default', description: 'Default value (as JSON literal)' },
    // --- object properties ---
    properties: {
      title: 'properties', description: 'Definition of each object property',
      type: 'object',
      additionalProperties: {
        type: 'object',
        title: 'property',
        properties: {
          title:       { type: 'string', title: 'title' },
          description: { type: 'string', title: 'description', format: 'textarea' },
          type: {
            type: 'string', title: 'type',
            enum: ['string', 'number', 'integer', 'boolean', 'object', 'array', 'null'],
          },
          format:    { type: 'string',  title: 'format' },
          default:   { type: 'string',  title: 'default' },
          minLength: { type: 'integer', title: 'minLength', minimum: 0 },
          maxLength: { type: 'integer', title: 'maxLength', minimum: 0 },
          minimum:   { type: 'number',  title: 'minimum' },
          maximum:   { type: 'number',  title: 'maximum' },
          pattern:   { type: 'string',  title: 'pattern' },
          enum: {
            title: 'enum', type: 'array',
            items: { type: 'string', title: 'value' },
          },
        },
      },
    },
    // --- array items ---
    items: {
      title: 'items', description: 'Schema for array items',
      type: 'object',
      properties: {
        type: {
          type: 'string', title: 'type',
          enum: ['string', 'number', 'integer', 'boolean', 'object', 'array', 'null'],
        },
        title:       { type: 'string', title: 'title' },
        description: { type: 'string', title: 'description' },
        format:      { type: 'string', title: 'format' },
        minimum:     { type: 'number', title: 'minimum' },
        maximum:     { type: 'number', title: 'maximum' },
        minLength:   { type: 'integer', title: 'minLength', minimum: 0 },
        maxLength:   { type: 'integer', title: 'maxLength', minimum: 0 },
        enum: { type: 'array', title: 'enum', items: { type: 'string', title: 'value' } },
      },
    },
  },
};

/** Whether `value` has the shape `meta` describes — all the way down for arrays. */
function fits(value: unknown, meta: MetaNode): boolean {
  switch (meta.type) {
    case 'string':
      return typeof value === 'string' && (!meta.enum || meta.enum.includes(value));
    case 'integer': return Number.isInteger(value);
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'boolean': return typeof value === 'boolean';
    case 'array':
      return Array.isArray(value) && (!meta.items || value.every(item => fits(item, meta.items!)));
    case 'object': return isObject(value);
    default: return true;
  }
}

/**
 * The form's starting value for `schema`, and the values held back from it
 * because the meta-schema cannot represent them (F05-FR-10). Keys the
 * meta-schema does not name (`$defs`, `allOf`, `x-*`) stay in the form value:
 * json-editor passes them through untouched.
 */
export function splitForForm(schema: unknown, meta: MetaNode = SCHEMA_META): { form: unknown; held: HeldValue[] } {
  const held: HeldValue[] = [];
  const walk = (value: unknown, node: MetaNode, path: string[]): unknown => {
    if (!isObject(value) || node.type !== 'object') { return value; }
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      const childMeta = node.properties?.[key] ?? node.additionalProperties;
      if (!childMeta) { out[key] = child; continue; }
      if (!fits(child, childMeta)) { held.push({ path: [...path, key], value: child }); continue; }
      out[key] = walk(child, childMeta, [...path, key]);
    }
    return out;
  };
  return { form: walk(schema, meta, []), held };
}

/**
 * `form` with the held values put back where they were — unless the user
 * removed the object that contained one, which then stays removed.
 */
export function restoreHeld(form: unknown, held: HeldValue[]): unknown {
  const result = structuredClone(form);
  for (const { path, value } of held) {
    let parent: unknown = result;
    for (const segment of path.slice(0, -1)) {
      parent = isObject(parent) ? parent[segment] : undefined;
    }
    const key = path[path.length - 1];
    if (isObject(parent) && !(key in parent)) { parent[key] = value; }
  }
  return result;
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The keys whose values differ from `before` to `after`, deepest first for objects. */
export function schemaChanges(before: unknown, after: unknown, path: string[] = []): SchemaChange[] {
  if (isObject(before) && isObject(after)) {
    const changes: SchemaChange[] = [];
    for (const key of Object.keys(before)) {
      if (!(key in after)) { changes.push({ path: [...path, key], value: undefined }); }
    }
    for (const [key, value] of Object.entries(after)) {
      if (!(key in before)) { changes.push({ path: [...path, key], value }); }
      else { changes.push(...schemaChanges(before[key], value, [...path, key])); }
    }
    return changes;
  }
  return sameJson(before, after) ? [] : [{ path, value: after }];
}

/** Indentation the JSON text already uses (first indented line), defaulting to two spaces. */
function detectIndent(text: string): { insertSpaces: boolean; tabSize: number } {
  const match = /\n([ \t]+)\S/.exec(text);
  if (!match) { return { insertSpaces: true, tabSize: 2 }; }
  return match[1].startsWith('\t')
    ? { insertSpaces: false, tabSize: 1 }
    : { insertSpaces: true, tabSize: match[1].length };
}

/** Parse schema text as the editor reads it: JSON with comments, or YAML. */
export function parseEditorSchema(text: string, yaml: boolean): { schema?: unknown; error?: string } {
  if (yaml) {
    const doc = YAML.parseDocument(text);
    if (doc.errors.length) { return { error: doc.errors[0].message }; }
    return { schema: doc.toJS() ?? {} };
  }
  if (!text.trim()) { return { schema: {} }; }
  const errors: ParseError[] = [];
  const schema = parseJsonc(text, errors, { allowTrailingComma: true });
  if (errors.length) { return { error: `the file is not valid JSON (error at offset ${errors[0].offset})` }; }
  return { schema: schema ?? {} };
}

/**
 * `text` with `changes` applied key by key: everything the changes do not
 * touch — formatting, key order, comments — stays as it was (F05-FR-11).
 */
export function applySchemaChanges(text: string, yaml: boolean, changes: SchemaChange[]): string {
  if (yaml) {
    const doc = YAML.parseDocument(text);
    for (const { path, value } of changes) {
      if (path.length === 0) { doc.contents = doc.createNode(value) as typeof doc.contents; continue; }
      const existing = doc.getIn(path, true);
      if (value === undefined) { doc.deleteIn(path); }
      // A scalar edited in place keeps its comments and quoting style.
      else if (YAML.isScalar(existing) && (value === null || typeof value !== 'object')) { existing.value = value; }
      else { doc.setIn(path, doc.createNode(value)); }
    }
    return doc.toString();
  }
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const formattingOptions = { ...detectIndent(text), eol };
  const unit = formattingOptions.insertSpaces ? ' '.repeat(formattingOptions.tabSize) : '\t';
  let result = text;
  for (const { path, value } of changes) {
    const inserted = value === undefined ? undefined : insertMember(result, path, value, unit, eol);
    result = inserted ?? applyEdits(result, modify(result, path, value, { formattingOptions }));
  }
  return result;
}

/** The indentation of the line `offset` is on. */
function lineIndent(text: string, offset: number): string {
  const start = text.lastIndexOf('\n', offset - 1) + 1;
  return /^[ \t]*/.exec(text.slice(start))![0];
}

/**
 * `text` with a new member added at the end of an existing object, or
 * `undefined` when `path` names no new key of an existing object.
 * jsonc-parser's own `modify` re-formats the preceding member too — an inline
 * `[1, 2]` gets spread over lines — so additions are written here.
 */
function insertMember(text: string, path: string[], value: unknown, unit: string, eol: string): string | undefined {
  const root = parseTree(text);
  const parent = root && (path.length === 1 ? root : findNodeAtLocation(root, path.slice(0, -1)));
  if (parent?.type !== 'object' || findNodeAtLocation(parent, [path[path.length - 1]])) { return undefined; }
  const members = parent.children ?? [];
  const last = members[members.length - 1];
  const indent = last ? lineIndent(text, last.offset) : lineIndent(text, parent.offset) + unit;
  const rendered = JSON.stringify(value, null, unit).split('\n').join(eol + indent);
  const member = `${JSON.stringify(path[path.length - 1])}: ${rendered}`;
  if (last) {
    const at = last.offset + last.length;
    return `${text.slice(0, at)},${eol}${indent}${member}${text.slice(at)}`;
  }
  const close = parent.offset + parent.length - 1;
  return `${text.slice(0, parent.offset + 1)}${eol}${indent}${member}${eol}${lineIndent(text, parent.offset)}${text.slice(close)}`;
}
