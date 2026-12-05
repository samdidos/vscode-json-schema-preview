// F01 — the preview's pure HTML and file preparation, kept out of the
// webview/subprocess glue in PreviewWebPanel.ts so it is unit-tested.

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { isObject } from '../core/schemaPointer';

/**
 * Hosts json-schema-for-humans' own templates load scripts from. They serve
 * fixed library builds (jQuery, Bootstrap, Font Awesome), not code a schema
 * author could write. Anything else — including a CDN that serves arbitrary
 * npm packages — is not trusted.
 */
const TEMPLATE_SCRIPT_HOSTS = ['code.jquery.com', 'stackpath.bootstrapcdn.com', 'use.fontawesome.com'];

const CSP_META = /<meta\b[^>]*http-equiv\s*=\s*["']?Content-Security-Policy["']?[^>]*>/gi;
const NONCE_ATTRIBUTE = /(<[a-z][^>]*?)[\s/]nonce\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi;

/**
 * The generated documentation, locked down for the webview (F01-FR-30):
 *
 * - one Content-Security-Policy, ours, at the start of `<head>`; any other is
 *   removed — a policy planted in `<body>` is ignored by the browser and could
 *   otherwise leave the page with none;
 * - the policy itself names the hosts the templates' libraries load from, and
 *   the browser enforces it against the `src` it actually fetches. No tag in
 *   the generated HTML is given the nonce — deciding which tags deserve one
 *   means reading attributes out of HTML with a pattern, and a tag written to
 *   be misread (`data-src` naming a trusted host, `src` another) would collect
 *   it. With `description_safe_mode` off, a schema description is copied into
 *   the page as raw HTML; a `<script>` in it is inline or from another host,
 *   so the policy blocks it, as it blocks inline event handlers, forms, frames
 *   and `<base>`.
 *
 * `nonce` is for the script the extension appends itself, afterwards.
 */
export function secureGeneratedHtml(html: string, nonce: string): string {
  let stamped = html.replace(CSP_META, '');
  // Repeated: one pass removes one nonce per tag, and a tag may carry several.
  for (let previous = ''; previous !== stamped;) {
    previous = stamped;
    stamped = stamped.replace(NONCE_ATTRIBUTE, '$1');
  }
  const hosts = TEMPLATE_SCRIPT_HOSTS.map(host => `https://${host}`).join(' ');
  const csp = `<meta http-equiv="Content-Security-Policy" ` +
    `content="default-src 'none'; script-src 'nonce-${nonce}' ${hosts}; ` +
    `style-src 'unsafe-inline' https:; img-src https: data:; font-src https: data:; ` +
    `base-uri 'none'; form-action 'none';">`;
  if (/<head\b[^>]*>/i.test(stamped)) {
    return stamped.replace(/<head\b[^>]*>/i, m => `${m}\n  ${csp}`);
  }
  return `<head>${csp}</head>${stamped}`;
}

/** A URI scheme (`https:`, `file:`, `urn:`) — but not a Windows drive letter. */
const HAS_SCHEME = /^[a-z][a-z0-9+.-]+:/i;

/**
 * `schema` with every relative `$ref` made absolute against `baseDir`
 * (F02-FR-08). The live preview renders unsaved text from a temporary file, so
 * a `$ref` to a sibling file must not be resolved against the temp directory.
 * Same-document refs (`#/…`) and refs with a scheme are left alone.
 */
export function absolutizeRelativeRefs(schema: unknown, baseDir: string): unknown {
  if (Array.isArray(schema)) { return schema.map(item => absolutizeRelativeRefs(item, baseDir)); }
  if (!isObject(schema)) { return schema; }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === '$ref' && typeof value === 'string' && value && !value.startsWith('#') && !HAS_SCHEME.test(value)) {
      const hash = value.indexOf('#');
      const file = hash === -1 ? value : value.slice(0, hash);
      out[key] = path.resolve(baseDir, decodeURIComponentSafe(file)) + (hash === -1 ? '' : value.slice(hash));
    } else {
      out[key] = absolutizeRelativeRefs(value, baseDir);
    }
  }
  return out;
}

function decodeURIComponentSafe(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

/**
 * Run `work` with a private, unpredictably named temporary directory that is
 * removed afterwards whatever happens — a render that times out leaves nothing
 * behind (F01-FR-31).
 */
export async function withTempDir<T>(work: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'jspreview-'));
  try {
    return await work(dir);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
