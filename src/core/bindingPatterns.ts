// F04 / F10 — pure helpers for schema-binding settings entries and the
// references users type: `fileMatch` pattern comparison, and input checks for
// the bind-by-URL flow. `vscode`-free.
import * as path from 'path';

/**
 * Validates a user-entered schema reference for the bind-by-URL flow: it must be
 * a non-empty http(s) URL or a relative (`./`) or absolute file path. Returns an
 * error message for the input box, or undefined when the input is acceptable.
 */
export function validateSchemaRefInput(v: string | undefined): string | undefined {
  if (!v?.trim()) { return 'Required'; }
  if (
    !v.startsWith('http://') &&
    !v.startsWith('https://') &&
    !v.startsWith('./') &&
    !path.isAbsolute(v)
  ) {
    return 'Enter an http/https URL or a relative/absolute file path';
  }
  return undefined;
}

/**
 * Removes an embedded `?token=` query parameter from GitHub raw content URLs.
 * GitHub appends these when you copy the URL from the "Raw" button on a private
 * repo. They are short-lived, expose credentials in plain text, and are redundant
 * once the extension's OAuth auth flow is used instead.
 */
export function stripEmbeddedUrlToken(url: string): string {
  try {
    const u = new URL(url);
    const isGitHub = u.hostname === 'github.com'
      || u.hostname.endsWith('.github.com')
      || u.hostname.endsWith('.githubusercontent.com');
    if (isGitHub && u.searchParams.has('token')) {
      u.searchParams.delete('token');
      return u.toString();
    }
  } catch { /* not a parseable URL — leave as-is */ }
  return url;
}

/** Strip leading ./ so that "./foo.json" and "foo.json" compare equal. */
export function normalise(p: string): string {
  return p.startsWith('./') ? p.slice(2) : p;
}

export function matchesFile(patterns: string[], relFile: string): boolean {
  return patterns.some(p => normalise(p) === normalise(relFile));
}

/** Remove a file pattern from a single-value or array value; returns undefined if empty. */
export function dropPattern(
  patterns: string | string[],
  relFile: string
): string | string[] | undefined {
  const arr = Array.isArray(patterns) ? patterns : [patterns];
  const kept = arr.filter(p => normalise(p) !== normalise(relFile));
  if (!kept.length) {return undefined;}
  return kept.length === 1 ? kept[0] : kept;
}
