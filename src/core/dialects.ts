// F03-FR-24 / F17-FR-22 / F34-FR-14 — custom meta-schemas (dialects): a
// `$schema` that names no standard draft. Pure and VS Code-free: callers load
// the meta-schema document (through the F03-FR-19 loader) and hand it in.

import type { SchemaDraft } from './ajvFactory';
import { isMetaSchemaUri } from './schemaPointer';

/**
 * The standard draft a `$schema` URI names, or undefined for a custom dialect.
 * A URI naming a draft by its date or number is that draft (the rule
 * `draftOf` always applied); any other json-schema.org meta-schema URI reads
 * as draft-07.
 */
export function standardDraftOf(uri: string): SchemaDraft | undefined {
  if (uri.includes('2020-12')) { return '2020-12'; }
  if (uri.includes('2019-09')) { return '2019-09'; }
  if (/draft-04/.test(uri)) { return 'draft-04'; }
  if (/draft-06/.test(uri)) { return 'draft-06'; }
  if (/draft-07/.test(uri) || isMetaSchemaUri(uri)) { return 'draft-07'; }
  return undefined;
}

/** A dialect known without loading its meta-schema: its draft and the keywords it adds. */
interface KnownDialect {
  draft: SchemaDraft;
  keywords: readonly string[];
}

/**
 * Dialects common enough to recognise offline. OpenAPI 3.1's base dialect is
 * 2020-12 plus the OAS vocabulary (`discriminator`, `xml`, `externalDocs`,
 * `example`); every dated revision of it lives under the same path.
 */
const KNOWN_DIALECTS: ReadonlyArray<{ prefix: string; dialect: KnownDialect }> = [
  {
    prefix: 'https://spec.openapis.org/oas/3.1/dialect/',
    dialect: { draft: '2020-12', keywords: ['discriminator', 'xml', 'externalDocs', 'example'] },
  },
];

/** The known dialect a `$schema` URI names, if any. */
export function knownDialect(uri: string): KnownDialect | undefined {
  return KNOWN_DIALECTS.find(k => uri.startsWith(k.prefix))?.dialect;
}

/**
 * Whether `uri` names a custom dialect whose meta-schema has to be loaded to
 * be understood: neither a standard draft nor a dialect known offline.
 */
export function needsMetaSchema(uri: string): boolean {
  return standardDraftOf(uri) === undefined && knownDialect(uri) === undefined;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The draft a meta-schema document is itself written in, if it declares a standard one. */
export function metaSchemaDraft(meta: unknown): SchemaDraft | undefined {
  if (!isObject(meta) || typeof meta.$schema !== 'string') { return undefined; }
  return standardDraftOf(meta.$schema) ?? knownDialect(meta.$schema)?.draft;
}

/**
 * Whether `doc` is a meta-schema: it is written in a standard draft and
 * defines a dialect — it declares `$vocabulary`, is the dynamic `meta` anchor,
 * or extends a standard meta-schema through `$ref` / `allOf`. An ordinary
 * schema also declares a standard `$schema`; these markers tell the two apart,
 * so a data file bound to an ordinary schema is never mistaken for a schema.
 */
export function looksLikeMetaSchema(doc: unknown): boolean {
  if (!isObject(doc) || typeof doc.$schema !== 'string' || standardDraftOf(doc.$schema) === undefined) {
    return false;
  }
  if (isObject(doc.$vocabulary) || doc.$dynamicAnchor === 'meta') { return true; }
  const refs = [doc.$ref, ...(Array.isArray(doc.allOf) ? doc.allOf.map(s => (isObject(s) ? s.$ref : undefined)) : [])];
  return refs.some(ref => typeof ref === 'string' && isMetaSchemaUri(ref));
}

/**
 * The keywords a dialect declares (F17-FR-22): the names under its
 * meta-schema's `properties`, and those of every meta-schema it extends
 * through `$ref` / `allOf` that `resolve` can supply — or the known dialect's
 * list when `uri` names one.
 */
export function declaredKeywords(
  uri: string,
  meta: unknown,
  resolve: (ref: string, base: string) => unknown = () => undefined,
): Set<string> {
  const keywords = new Set<string>(knownDialect(uri)?.keywords ?? []);
  const seen = new Set<unknown>();
  const visit = (doc: unknown, base: string, depth: number): void => {
    if (!isObject(doc) || seen.has(doc) || depth > 8) { return; }
    seen.add(doc);
    if (isObject(doc.properties)) { Object.keys(doc.properties).forEach(k => keywords.add(k)); }
    const own = typeof doc.$id === 'string' ? safeResolve(doc.$id, base) ?? base : base;
    const refs = [doc.$ref, ...(Array.isArray(doc.allOf) ? doc.allOf.map(s => (isObject(s) ? s.$ref : undefined)) : [])];
    for (const ref of refs) {
      if (typeof ref !== 'string' || isMetaSchemaUri(ref)) { continue; }
      const target = safeResolve(ref, own);
      if (target) { visit(resolve(target, own), target, depth + 1); }
    }
  };
  visit(meta, uri, 0);
  return keywords;
}

function safeResolve(ref: string, base: string): string | undefined {
  try {
    const url = new URL(ref, base);
    url.hash = '';
    return url.href;
  } catch {
    return undefined;
  }
}

/** The line said, once per schema, when a custom meta-schema cannot be loaded (F03-FR-24). */
export function metaSchemaFallbackNotice(uri: string, reason: string): string {
  return `Meta-schema "${uri}" could not be loaded (${reason}) — validating with the draft inferred from the schema's keywords.`;
}
