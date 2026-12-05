// Explicit default sort order for the Node scripts — UTF-16 code-unit order,
// exactly what `Array.prototype.sort()` does with no comparator. Generated
// files (the traceability matrix, mutation-score.json, reports) depend on it
// being identical on every machine, which `localeCompare` would not be.
// Mirrors src/core/compare.ts, which the extension bundle uses.

/** @param {string} a @param {string} b @returns {number} */
export function byCodeUnit(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}
