// F27-FR-21 — glob patterns, matched by the CLI itself so a quoted pattern
// behaves the same whatever shell (or none) launched it. Pure and
// `vscode`-free: the toolkit walks the directory and asks this module which
// paths match.

/** Whether a file argument is a glob pattern rather than a plain path. */
export function isGlob(arg: string): boolean {
  return /[*?{]/.test(arg);
}

/**
 * Split a pattern into the directory to walk — its leading segments without
 * glob syntax — and the rest, matched against paths relative to that
 * directory. `src/**\/*.json` walks `src` for `**\/*.json`; `*.json` walks `.`.
 */
export function splitGlobBase(pattern: string): { base: string; rest: string } {
  const segments = pattern.split('/');
  const firstGlob = segments.findIndex(isGlob);
  if (firstGlob <= 0) {
    return { base: firstGlob === 0 ? '.' : pattern, rest: firstGlob === 0 ? pattern : '' };
  }
  return { base: segments.slice(0, firstGlob).join('/') || '/', rest: segments.slice(firstGlob).join('/') };
}

/**
 * A regular expression matching the whole of a `/`-separated path against a
 * glob: `*` any run of characters within one segment, `?` one such character,
 * `**` as a whole segment any number of segments (none included), and
 * `{a,b}` either alternative (nestable). Every other character is literal.
 */
export function globToRegExp(pattern: string): RegExp {
  // An unbalanced `{` or `}` is literal, not a group.
  const grouping = isBalanced(pattern);
  let source = '';
  let braces = 0;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*') {
      const segmentStart = i === 0 || pattern[i - 1] === '/';
      if (pattern[i + 1] === '*' && segmentStart && (i + 2 === pattern.length || pattern[i + 2] === '/')) {
        // `**/` matches any number of whole segments; a trailing `**` anything.
        source += i + 2 === pattern.length ? '.*' : '(?:[^/]*/)*';
        i += 2;
      } else {
        source += '[^/]*';
      }
    } else if (c === '?') {
      source += '[^/]';
    } else if (c === '{' && grouping) {
      braces++;
      source += '(?:';
    } else if (c === '}' && braces > 0) {
      braces--;
      source += ')';
    } else if (c === ',' && braces > 0) {
      source += '|';
    } else {
      source += c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    }
  }
  return new RegExp(`^${source}$`);
}

function isBalanced(pattern: string): boolean {
  let depth = 0;
  for (const c of pattern) {
    if (c === '{') { depth++; }
    if (c === '}' && --depth < 0) { return false; }
  }
  return depth === 0;
}
