// F17 — schema quality linting. Pure, VS Code-free: builds a lightweight,
// offset-carrying tree from JSON/JSONC (jsonc-parser) or YAML (yaml AST) and
// runs a set of rule functions over it, returning findings with precise source
// ranges. The manager layer maps findings to diagnostics/code actions.

import { parseTree, type Node } from 'jsonc-parser';
import { parseDocument, isMap, isSeq, isScalar, isPair } from 'yaml';
import { isYaml } from './languages';
import { createAjv, draftOf } from './ajvFactory';
import { parseJsonPointer } from './schemaPointer';
import {
  checkContradiction, checkKeywordAppliesToType, checkRequiredDeclared, checkUnresolvedRef,
  enterResource, indexDocument, type CorrectnessOptions, type DocumentIndex, type NodeContext,
} from './schemaLintCorrectness';
import { knownDialect } from './dialects';

// ── Normalised schema tree ───────────────────────────────────────────────────

export type Sev = 'hint' | 'info' | 'warning' | 'error';

interface PropEntry { key: string; keyOffset: number; keyLength: number; value: TreeNode; }

export type TreeNode =
  | { kind: 'object'; offset: number; length: number; props: PropEntry[] }
  | { kind: 'array'; offset: number; length: number; items: TreeNode[] }
  | { kind: 'scalar'; offset: number; length: number; value: string | number | boolean | null };

interface LintFix {
  /** 'insertText' inserts at `atOffset`; 'replaceRange' rewrites [offset,offset+length). */
  kind: 'insertText' | 'replaceRange' | 'command';
  title: string;
  atOffset?: number;
  offset?: number;
  length?: number;
  text?: string;
  command?: string;
}

export interface LintFinding {
  ruleId: string;
  message: string;
  offset: number;
  length: number;
  defaultSeverity: Sev;
  fix?: LintFix;
}

/** Build a normalised tree from schema text, or undefined if it does not parse. */
export function buildSchemaTree(text: string, languageId: string): TreeNode | undefined {
  return isYaml(languageId) ? buildYaml(text) : buildJson(text);
}

function buildJson(text: string): TreeNode | undefined {
  const root = parseTree(text);
  return root ? fromJsonNode(root) : undefined;
}

function fromJsonNode(node: Node): TreeNode {
  if (node.type === 'object') {
    const props: PropEntry[] = [];
    for (const child of node.children ?? []) {
      if (child.type !== 'property') { continue; }
      const keyNode = child.children?.[0];
      const valNode = child.children?.[1];
      if (!keyNode || !valNode) { continue; }
      props.push({
        key: String(keyNode.value),
        keyOffset: keyNode.offset,
        keyLength: keyNode.length,
        value: fromJsonNode(valNode),
      });
    }
    return { kind: 'object', offset: node.offset, length: node.length, props };
  }
  if (node.type === 'array') {
    return { kind: 'array', offset: node.offset, length: node.length, items: (node.children ?? []).map(fromJsonNode) };
  }
  return { kind: 'scalar', offset: node.offset, length: node.length, value: node.value ?? null };
}

function buildYaml(text: string): TreeNode | undefined {
  let doc;
  try { doc = parseDocument(text); } catch { return undefined; }
  if (!doc.contents) { return undefined; }
  return fromYamlNode(doc.contents);
}

function fromYamlNode(node: unknown): TreeNode {
  const range = (node as { range?: [number, number, number] }).range ?? [0, 0, 0];
  if (isMap(node)) {
    const props: PropEntry[] = [];
    for (const item of node.items) {
      if (!isPair(item) || !isScalar(item.key)) { continue; }
      const kr = (item.key as { range?: [number, number, number] }).range ?? range;
      props.push({
        key: String(item.key.value),
        keyOffset: kr[0],
        keyLength: kr[1] - kr[0],
        value: fromYamlNode(item.value),
      });
    }
    return { kind: 'object', offset: range[0], length: range[1] - range[0], props };
  }
  if (isSeq(node)) {
    return { kind: 'array', offset: range[0], length: range[1] - range[0], items: node.items.map(fromYamlNode) };
  }
  const value = isScalar(node) ? (node.value as string | number | boolean | null) : null;
  return { kind: 'scalar', offset: range[0], length: range[1] - range[0], value };
}

// ── Keyword vocabulary (union across drafts) ─────────────────────────────────

const KNOWN_KEYWORDS = new Set([
  '$schema', '$id', 'id', '$ref', '$defs', 'definitions', '$anchor', '$comment',
  '$dynamicRef', '$dynamicAnchor', '$vocabulary', '$recursiveRef', '$recursiveAnchor',
  'allOf', 'anyOf', 'oneOf', 'not', 'if', 'then', 'else', 'properties',
  'patternProperties', 'additionalProperties', 'dependentSchemas', 'propertyNames',
  'items', 'prefixItems', 'additionalItems', 'contains', 'unevaluatedProperties',
  'unevaluatedItems', 'dependencies', 'type', 'enum', 'const', 'multipleOf',
  'maximum', 'exclusiveMaximum', 'minimum', 'exclusiveMinimum', 'maxLength',
  'minLength', 'pattern', 'maxItems', 'minItems', 'uniqueItems', 'maxContains',
  'minContains', 'maxProperties', 'minProperties', 'required', 'dependentRequired',
  'title', 'description', 'default', 'deprecated', 'readOnly', 'writeOnly',
  'examples', 'format', 'contentMediaType', 'contentEncoding', 'contentSchema',
]);

const SCHEMA_VALUED = new Set([
  'additionalProperties', 'additionalItems', 'contains', 'not', 'if', 'then',
  'else', 'propertyNames', 'unevaluatedProperties', 'unevaluatedItems', 'contentSchema',
]);
const MAP_OF_SCHEMAS = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas']);
const ARRAY_OF_SCHEMAS = new Set(['allOf', 'anyOf', 'oneOf', 'prefixItems']);
const DATA_KEYWORDS = new Set(['const', 'default', 'examples', 'enum']);

const KNOWN_LIST = [...KNOWN_KEYWORDS];

// ── Rule engine ──────────────────────────────────────────────────────────────

function prop(node: Extract<TreeNode, { kind: 'object' }>, key: string): PropEntry | undefined {
  return node.props.find(p => p.key === key);
}

/** Levenshtein distance, used to suggest the nearest keyword for a likely typo. */
export function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) { dp[0][j] = j; }
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[a.length][b.length];
}

function nearestKeyword(key: string): string | undefined {
  let best: string | undefined;
  let bestD = 3;
  for (const kw of KNOWN_LIST) {
    const d = editDistance(key, kw);
    if (d < bestD) { bestD = d; best = kw; }
  }
  return best;
}

/**
 * Lint a schema document. Returns findings carrying their default severity;
 * the caller applies per-rule severity overrides and skips `off` rules.
 */
export function lintSchema(
  text: string,
  languageId: string,
  options: CorrectnessOptions & { declaredKeywords?: ReadonlySet<string> } = {},
): LintFinding[] {
  const root = buildSchemaTree(text, languageId);
  if (!root || root.kind !== 'object') { return []; }
  // F17-FR-22 — keywords the schema's dialect declares are not unknown: those
  // the caller read from its custom meta-schema, and a known dialect's own.
  const dialect = prop(root, '$schema')?.value;
  const declared = new Set<string>([
    ...(options.declaredKeywords ?? []),
    ...(dialect?.kind === 'scalar' && typeof dialect.value === 'string' ? knownDialect(dialect.value)?.keywords ?? [] : []),
  ]);
  const findings: LintFinding[] = [];
  const isJson = !isYaml(languageId);

  // Root-only rules.
  if (!prop(root, '$schema')) {
    findings.push({
      ruleId: 'require-schema-declaration',
      message: 'Root schema should declare "$schema" so its draft is unambiguous.',
      offset: root.offset, length: 1, defaultSeverity: 'info',
      fix: { kind: 'command', title: 'Insert $schema declaration…', command: 'jsonschema.lint.insertSchemaDeclaration' },
    });
  }
  if (!prop(root, '$id') && !prop(root, 'id')) {
    findings.push({
      ruleId: 'require-root-id',
      message: 'Root schema should declare "$id" when referenced by other files.',
      offset: root.offset, length: 1, defaultSeverity: 'hint',
    });
  }
  if (!prop(root, 'description') && !prop(root, 'title')) {
    findings.push({
      ruleId: 'require-descriptions',
      message: 'Root schema should have a "description" (or "title").',
      offset: root.offset, length: 1, defaultSeverity: 'hint',
    });
  }

  checkMetaSchema(root, findings);
  const run: Run = { findings, isJson, compile: createSubCompiler(), index: indexDocument(root), options, declared };
  walkSchema(root, run, enterResource(root, { resource: root, remoteBase: false, inApplicator: false }));
  return findings;
}

/**
 * F17-FR-16 — the schema checked against its own draft's meta-schema: a
 * misspelt type name (`"type": "strnig"`), a duplicated `required` entry, a
 * `minimum` written as a string. These are not unknown keywords — the keyword
 * is right, its value is not — and Ajv's `strict: false` validation would
 * otherwise ignore or misread them without a word. One finding per offending
 * location, with the most specific message Ajv gave for it. Draft-04 schemas
 * are not checked (Ajv ships no draft-04 meta-schema).
 */
function checkMetaSchema(root: Extract<TreeNode, { kind: 'object' }>, findings: LintFinding[]): void {
  const schema = toPlain(root);
  if (draftOf(schema) === 'draft-04') { return; }
  let errors: Array<{ instancePath: string; keyword: string; message?: string; params?: Record<string, unknown> }>;
  try {
    const ajv = createAjv(schema, { strict: false, allErrors: true, validateFormats: false, validateSchema: false });
    const declared = typeof (schema as Record<string, unknown>).$schema === 'string';
    const metaId = declared ? ((schema as Record<string, unknown>).$schema as string).replace(/#$/, '') : ajv.defaultMeta();
    const meta = typeof metaId === 'string' ? ajv.getSchema(metaId) ?? ajv.getSchema(`${metaId}#`) : undefined;
    if (!meta) { return; }
    if (meta(schema)) { return; }
    errors = (meta.errors ?? []) as typeof errors;
  } catch {
    return;
  }
  const COMBINATORS = new Set(['anyOf', 'oneOf', 'allOf', 'if', 'not', '$ref', '$dynamicRef']);
  const byPath = new Map<string, typeof errors[number]>();
  for (const error of errors) {
    const current = byPath.get(error.instancePath);
    if (!current || (COMBINATORS.has(current.keyword) && !COMBINATORS.has(error.keyword))) {
      byPath.set(error.instancePath, error);
    }
  }
  for (const [pointer, error] of byPath) {
    const node = nodeAt(root, parseJsonPointer(pointer));
    if (!node) { continue; }
    const allowed = Array.isArray(error.params?.allowedValues)
      ? ` (allowed: ${(error.params!.allowedValues as unknown[]).map(v => JSON.stringify(v)).join(', ')})`
      : '';
    findings.push({
      ruleId: 'valid-schema',
      message: `Not a valid schema: ${pointer || '(root)'} ${error.message ?? 'is invalid'}${allowed}.`,
      offset: node.offset, length: node.length, defaultSeverity: 'warning',
    });
  }
}

/** The tree node at a JSON Pointer's segments, or undefined. */
function nodeAt(node: TreeNode, segments: string[]): TreeNode | undefined {
  let current: TreeNode | undefined = node;
  for (const segment of segments) {
    if (!current) { return undefined; }
    if (current.kind === 'object') { current = current.props.find(p => p.key === segment)?.value; }
    else if (current.kind === 'array') { current = current.items[Number(segment)]; }
    else { return undefined; }
  }
  return current;
}

/** What one lint run carries down the walk. */
interface Run {
  findings: LintFinding[];
  isJson: boolean;
  compile: SubCompiler;
  index: DocumentIndex;
  options: CorrectnessOptions;
  /** F17-FR-22 — keywords the schema's dialect declares, so not unknown. */
  declared: ReadonlySet<string>;
}

/** Keywords whose subschemas are combined with their parent rather than standing alone. */
const APPLICATOR_POSITIONS = new Set(['allOf', 'anyOf', 'oneOf', 'not', 'if', 'then', 'else', 'dependentSchemas', 'dependencies']);

/** Recursively lint one schema-position object node. */
function walkSchema(node: TreeNode, run: Run, parent: NodeContext): void {
  if (node.kind !== 'object') { return; }
  const context = enterResource(node, parent);
  const { findings, isJson } = run;
  const child = (sub: TreeNode, inApplicator = false): void =>
    walkSchema(sub, run, { ...context, inApplicator });

  for (const entry of node.props) {
    const { key, value } = entry;
    const applicator = APPLICATOR_POSITIONS.has(key);

    if (SCHEMA_VALUED.has(key)) {
      child(value, applicator);
    } else if (MAP_OF_SCHEMAS.has(key) && value.kind === 'object') {
      for (const sub of value.props) {
        if (key === 'properties') { checkPropertyDescription(sub, findings); }
        child(sub.value, applicator);
      }
    } else if (ARRAY_OF_SCHEMAS.has(key) && value.kind === 'array') {
      value.items.forEach(it => child(it, applicator));
    } else if (key === 'items') {
      if (value.kind === 'array') { value.items.forEach(it => child(it)); }
      else { child(value); }
    } else if (key === 'dependencies' && value.kind === 'object') {
      value.props.forEach(sub => { if (sub.value.kind === 'object') { child(sub.value, true); } });
    } else if (key === 'enum') {
      checkDuplicateEnum(value, findings, isJson);
    } else if (!DATA_KEYWORDS.has(key) && !isKnownOrExtension(key) && !run.declared.has(key)) {
      findings.push(unknownKeywordFinding(entry));
    }
  }

  checkExplicitAdditionalProperties(node, findings, isJson);
  checkUnresolvedRef(node, context, run.index, run.options, findings);
  const declaredReported = checkRequiredDeclared(node, context, findings);
  checkEmptyRequired(node, findings, declaredReported);
  checkKeywordAppliesToType(node, findings);
  checkContradiction(node, findings);
  checkAnnotationValues(node, findings, run.compile);
}

function isKnownOrExtension(key: string): boolean {
  // Vendor extensions (`x-`/`x_`) are conventionally allowed and not flagged.
  return KNOWN_KEYWORDS.has(key) || /^x[-_]/i.test(key);
}

function unknownKeywordFinding(entry: PropEntry): LintFinding {
  const near = nearestKeyword(entry.key);
  const suffix = near ? ` Did you mean "${near}"?` : '';
  return {
    ruleId: 'no-unknown-keywords',
    message: `Unknown schema keyword "${entry.key}".${suffix}`,
    offset: entry.keyOffset, length: entry.keyLength, defaultSeverity: 'warning',
  };
}

function checkPropertyDescription(sub: PropEntry, findings: LintFinding[]): void {
  const v = sub.value;
  if (v.kind !== 'object') { return; }
  const desc = prop(v, 'description');
  const hasDesc = desc && desc.value.kind === 'scalar' && String(desc.value.value).trim() !== '';
  if (!hasDesc) {
    findings.push({
      ruleId: 'require-descriptions',
      message: `Property "${sub.key}" should have a "description".`,
      offset: sub.keyOffset, length: sub.keyLength, defaultSeverity: 'hint',
    });
  }
}

function checkExplicitAdditionalProperties(
  node: Extract<TreeNode, { kind: 'object' }>,
  findings: LintFinding[],
  isJson: boolean,
): void {
  if (!prop(node, 'properties')) { return; }
  if (prop(node, 'additionalProperties')) { return; }
  findings.push({
    ruleId: 'explicit-additional-properties',
    message: 'Object schema with "properties" should set "additionalProperties" explicitly.',
    offset: node.offset, length: 1, defaultSeverity: 'hint',
    fix: isJson
      ? { kind: 'insertText', title: 'Add "additionalProperties": false', atOffset: node.offset + 1, text: '\n"additionalProperties": false,' }
      : undefined,
  });
}

function checkEmptyRequired(
  node: Extract<TreeNode, { kind: 'object' }>,
  findings: LintFinding[],
  alreadyReported: Set<number>,
): void {
  const required = prop(node, 'required');
  const addl = prop(node, 'additionalProperties');
  const closed = addl?.value.kind === 'scalar' && addl.value.value === false;
  if (!required || required.value.kind !== 'array' || !closed) { return; }
  const propsNode = prop(node, 'properties');
  const declared = new Set(
    propsNode?.value.kind === 'object' ? propsNode.value.props.map(p => p.key) : [],
  );
  for (const item of required.value.items) {
    if (alreadyReported.has(item.offset)) { continue; }
    if (item.kind === 'scalar' && typeof item.value === 'string' && !declared.has(item.value)) {
      findings.push({
        ruleId: 'no-empty-required',
        message: `Required property "${item.value}" is not declared in "properties" (and additionalProperties is false).`,
        offset: item.offset, length: item.length, defaultSeverity: 'warning',
      });
    }
  }
}

function checkDuplicateEnum(value: TreeNode, findings: LintFinding[], isJson: boolean): void {
  if (value.kind !== 'array') { return; }
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const item of value.items) {
    const norm = normaliseScalar(item);
    if (!seen.has(norm)) { seen.add(norm); unique.push(norm); }
  }
  if (unique.length === value.items.length) { return; }
  findings.push({
    ruleId: 'no-duplicate-enum',
    message: 'Enum contains duplicate values.',
    offset: value.offset, length: value.length, defaultSeverity: 'warning',
    fix: isJson
      ? { kind: 'replaceRange', title: 'Remove duplicate enum values', offset: value.offset, length: value.length, text: `[${unique.join(', ')}]` }
      : undefined,
  });
}

// ── examples / default validation (F17-FR-13/14/15) ──────────────────────────

/** Compile a subschema into a value predicate, or undefined when it cannot be
 *  compiled (an unsupported or malformed subschema is skipped, never reported). */
type SubCompiler = (schema: Record<string, unknown>) => ((value: unknown) => boolean) | undefined;

/** Keywords that carry no constraint, so a subschema of only these accepts
 *  everything and is not worth compiling. */
const ANNOTATION_ONLY = new Set([
  'title', 'description', 'examples', 'default', 'deprecated', 'readOnly',
  'writeOnly', '$comment', '$schema', '$id', 'id', '$anchor',
]);

/** One Ajv per lint run: it memoises compiled subschemas (a big schema repeats
 *  the same shapes) and is discarded with the run, so nothing accumulates. */
function createSubCompiler(): SubCompiler {
   
  const Ajv = require('ajv').default as new (o: object) => import('ajv').default;
  const ajv = new Ajv({ strict: false, allErrors: false, validateFormats: false });
  return (schema) => {
    try {
      return ajv.compile(schema) as (value: unknown) => boolean;
    } catch {
      return undefined;
    }
  };
}

/** Plain JS value of a subtree, for handing to Ajv. */
function toPlain(node: TreeNode): unknown {
  if (node.kind === 'scalar') { return node.value; }
  if (node.kind === 'array') { return node.items.map(toPlain); }
  const out: Record<string, unknown> = {};
  for (const p of node.props) { out[p.key] = toPlain(p.value); }
  return out;
}

/** True when a `$ref` appears anywhere in the value (F17-FR-15): the local
 *  subschema alone cannot be evaluated, so the rules stay silent rather than
 *  report a false positive against an unresolved reference. */
function containsRef(value: unknown): boolean {
  if (Array.isArray(value)) { return value.some(containsRef); }
  if (!value || typeof value !== 'object') { return false; }
  const record = value as Record<string, unknown>;
  if (typeof record.$ref === 'string') { return true; }
  return Object.values(record).some(containsRef);
}

/**
 * F17-FR-13/14 — check a subschema's own `examples` entries and `default`
 * against the constraints that subschema declares. An example that contradicts
 * the contract it illustrates is among the most common real schema defects, and
 * nothing else checks it: language servers validate documents against schemas,
 * never a schema's annotations against itself.
 */
function checkAnnotationValues(
  node: Extract<TreeNode, { kind: 'object' }>,
  findings: LintFinding[],
  compile: SubCompiler,
): void {
  const examples = prop(node, 'examples');
  const dflt = prop(node, 'default');
  if (!examples && !dflt) { return; }

  const plain = toPlain(node) as Record<string, unknown>;
  const constraints: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(plain)) {
    if (!ANNOTATION_ONLY.has(key)) { constraints[key] = value; }
  }
  if (!Object.keys(constraints).length) { return; }
  if (containsRef(constraints)) { return; }

  const validate = compile(constraints);
  if (!validate) { return; }

  if (examples?.value.kind === 'array') {
    examples.value.items.forEach((item, index) => {
      if (validate(toPlain(item))) { return; }
      findings.push({
        ruleId: 'valid-examples',
        message: `Example ${index + 1} does not satisfy this subschema.`,
        offset: item.offset, length: item.length, defaultSeverity: 'warning',
      });
    });
  }

  if (dflt && !validate(toPlain(dflt.value))) {
    findings.push({
      ruleId: 'valid-default',
      message: 'The "default" value does not satisfy this subschema.',
      offset: dflt.value.offset, length: dflt.value.length, defaultSeverity: 'warning',
    });
  }
}

/** Deep, order-sensitive JSON key of a scalar/array/object subtree for equality. */
function normaliseScalar(node: TreeNode): string {
  if (node.kind === 'scalar') { return JSON.stringify(node.value); }
  if (node.kind === 'array') { return `[${node.items.map(normaliseScalar).join(',')}]`; }
  return `{${node.props.map(p => `${JSON.stringify(p.key)}:${normaliseScalar(p.value)}`).join(',')}}`;
}
