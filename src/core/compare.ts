/**
 * Orders strings by UTF-16 code unit — exactly what `Array.prototype.sort()`
 * does with no comparator, but stated explicitly.
 *
 * Used wherever output must be deterministic and stable across machines
 * (sorted object keys, file lists, inferred enums). `localeCompare` would
 * vary with the host locale and ICU data, which is the wrong property for
 * reproducible output.
 */
export function byCodeUnit(a: string, b: string): number {
  if (a < b) { return -1; }
  if (a > b) { return 1; }
  return 0;
}
