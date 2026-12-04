// Text escaping for generated markup (HTML pages and SVG). Pure and
// dependency-free, so engine modules that render SVG or HTML strings (the ref
// graph, the fallback preview) share it without depending on webview plumbing.

/** Escape `&`, `<` and `>` for use as element text content. */
export function sanitizeHtml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
