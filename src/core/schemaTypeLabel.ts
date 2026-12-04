// A one-line, human-readable label for a subschema's type — shown in the
// fallback preview, hovers, the schema outline and TOML IntelliSense. Pure.

type Sub = Record<string, unknown>;

function asObject(v: unknown): Sub | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Sub) : undefined;
}

/** Human-readable type label for a subschema. Never throws. */
export function describeType(sub: unknown): string {
  const o = asObject(sub);
  if (!o) {return 'any';}
  if (typeof o.$ref === 'string') {return `$ref: ${o.$ref}`;}
  if (Array.isArray(o.type)) {return o.type.map(String).join(' | ');}
  if (typeof o.type === 'string') {
    if (o.type === 'array' && asObject(o.items)) {return `array<${describeType(o.items)}>`;}
    return o.type;
  }
  if (Array.isArray(o.enum)) {return 'enum';}
  if (asObject(o.properties)) {return 'object';}
  return 'any';
}
