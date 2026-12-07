// F01-FR-02 / F34-FR-10..13 — whether a document is itself a JSON Schema (as
// opposed to data bound to one), decided from its text, language and name.
// Pure and `vscode`-free; `schemaDocuments.ts` adapts it to an editor document.
import { isMetaSchemaUri } from './schemaPointer';
import { isYaml, stripJsoncComments } from './languages';

/** How far beyond a meta-`$schema` declaration detection may infer (F34-FR-13). */
export type SchemaDetection = 'auto' | 'filename' | 'strict';

// F34-FR-10 — conventional schema file names. A new `order.schema.json` is a
// schema the moment it exists, which is exactly when the "insert $schema" fix
// (F17) is most useful — so detection must not wait for the `$schema` line it
// is meant to add.
// Matched against the base name alone. Testing the whole path with a
// `[^/]+\.schema\.` pattern is ambiguous — `[^/]` also matches `.`, so a path
// of many dotted segments makes the engine try every split.
const SCHEMA_BASENAMES = new Set(['schema.json', 'schema.yaml', 'schema.yml']);
const SCHEMA_SUFFIX_RE = /\.schema\.(json|ya?ml)$/i;

export function looksLikeSchemaFileName(fsPathOrUri: string): boolean {
  const base = fsPathOrUri.replace(/\\/g, '/').split('/').pop() ?? '';
  return SCHEMA_BASENAMES.has(base.toLowerCase()) || SCHEMA_SUFFIX_RE.test(base);
}

/**
 * F34-FR-10 — structural heuristic for a schema with no `$schema` line: a root
 * object that declares a definitions container alongside `properties`, or
 * `properties` alongside `type: "object"`. Deliberately narrow: a bare
 * `properties` key is common in ordinary config data.
 */
export function hasSchemaShape(root: unknown): boolean {
  if (!root || typeof root !== 'object' || Array.isArray(root)) { return false; }
  const value = root as Record<string, unknown>;
  const props = value.properties;
  if (!props || typeof props !== 'object' || Array.isArray(props)) { return false; }
  const hasDefs = ['$defs', 'definitions'].some(
    key => !!value[key] && typeof value[key] === 'object' && !Array.isArray(value[key]),
  );
  return hasDefs || value.type === 'object';
}

/** Top-level YAML keys, for the shape heuristic without a full parse. */
function yamlTopLevelKeys(text: string): Set<string> {
  const keys = new Set<string>();
  for (const line of text.split('\n')) {
    const match = /^([$A-Za-z_][\w$-]*):/.exec(line);
    if (match) { keys.add(match[1]); }
  }
  return keys;
}

/**
 * Whether `text` (in `languageId`, at `filePath`) is a JSON Schema document.
 *
 * F01-FR-02 — a `$schema` key alone isn't enough: a data file bound via inline
 * `$schema` (F10) also carries that key, pointing *at* a schema rather than
 * declaring itself to be one. Only a value naming an official JSON Schema
 * meta-schema means "this document is itself a schema" — the same rule
 * workspace validation and the CLI use (`isMetaSchemaUri`).
 *
 * F34-FR-14 — `isMetaSchema` (supplied by the editor, which can read files)
 * says whether any other `$schema` value names a custom meta-schema; the
 * document is then a schema written in that dialect, not data bound to it.
 *
 * F34-FR-13 — `detection` bounds how far past a meta-`$schema` declaration we
 * may infer. Both heuristics can take a working affordance away from a data
 * file that merely looks schema-shaped, so each is separately switchable; the
 * declaration itself is honoured at every level.
 */
export function isSchemaText(
  text: string,
  languageId: string,
  filePath: string,
  detection: SchemaDetection,
  isMetaSchema: (ref: string) => boolean = () => false,
): boolean {
  // F34-FR-14 — a `$schema` naming a custom meta-schema also declares a schema.
  const declaresSchema = (value: unknown): boolean =>
    isMetaSchemaUri(value) || (typeof value === 'string' && isMetaSchema(value));
  const byName = detection !== 'strict';
  const byShape = detection === 'auto';
  if (languageId === 'json' || languageId === 'jsonc') {
    let json: unknown;
    try {
      json = JSON.parse(languageId === 'jsonc' ? stripJsoncComments(text) : text);
    } catch {
      // Unparsable: fall back to the file name so a schema being typed keeps
      // its toolbar between valid states.
      return byName && looksLikeSchemaFileName(filePath);
    }
    const declared = (json as Record<string, unknown> | null)?.$schema;
    // F34-FR-11 — a `$schema` pointing at anything but the meta-schema means
    // this document is *bound to* a schema (F10), so it is data whatever its
    // name or shape. The declaration always wins over the two heuristics, and
    // is honoured at every detection level (F34-FR-13).
    if (declared !== undefined) { return declaresSchema(declared); }
    return (byName && looksLikeSchemaFileName(filePath)) || (byShape && hasSchemaShape(json));
  }
  if (isYaml(languageId)) {
    // No `\s*` before the capture: it overlapped `.+` and backtracked
    // (Sonar S8786); the captured value is trimmed below instead.
    const match = /^\$schema:(.+)$/m.exec(text);
    if (match) {
      return declaresSchema(match[1].trim().replace(/^["']|["']$/g, ''));
    }
    if (byName && looksLikeSchemaFileName(filePath)) { return true; }
    if (!byShape) { return false; }
    const keys = yamlTopLevelKeys(text);
    return keys.has('properties') && (keys.has('$defs') || keys.has('definitions') || /^type:\s*["']?object/m.test(text));
  }
  // jsonl files are always data, never schemas
  return false;
}
