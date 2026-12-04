// F32-FR-08 — what "Explain this finding" sends besides the message and the
// value: the schema rule the finding is about, never the whole document.
// Pure and VS Code-free (F32-NFR-01).

import { parseTree, findNodeAtOffset, type Node } from 'jsonc-parser';
import * as YAML from 'yaml';
import { isObject, parseJsonPointer, resolvePointer } from '../schemaPointer';

/**
 * The subschema an Ajv error's `schemaPath` (`#/properties/age/minimum`)
 * points into — the object holding the failing keyword — as JSON text, or
 * undefined when the path leaves the root document (an external `$ref`).
 */
export function governingSubschema(schema: unknown, schemaPath: string): string | undefined {
  const segments = parseJsonPointer(schemaPath);
  const holder = resolvePointer(schema, segments.slice(0, -1));
  if (!isObject(holder) && typeof holder !== 'boolean') { return undefined; }
  return JSON.stringify(holder, null, 2);
}

/**
 * The innermost object enclosing `offset` in a JSON or YAML schema document,
 * as JSON text — the subschema a lint finding at that position is about.
 */
export function subschemaAround(text: string, offset: number, yaml: boolean): string | undefined {
  if (yaml) { return yamlObjectAround(text, offset); }
  const root = parseTree(text);
  let node: Node | undefined = root && findNodeAtOffset(root, offset, true);
  while (node && node.type !== 'object') { node = node.parent; }
  node ??= root?.type === 'object' ? root : undefined;
  return node ? text.slice(node.offset, node.offset + node.length) : undefined;
}

function yamlObjectAround(text: string, offset: number): string | undefined {
  const doc = YAML.parseDocument(text);
  if (doc.errors.length) { return undefined; }
  let found: YAML.YAMLMap | undefined;
  YAML.visit(doc, {
    Map(_key, node) {
      const [start, , end] = node.range ?? [0, 0, 0];
      // The innermost map containing the offset is the last one visited.
      if (offset >= start && offset <= end) { found = node; }
    },
  });
  return found ? JSON.stringify(found.toJSON(), null, 2) : undefined;
}
