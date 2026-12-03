// Spec titles and matrix notes are written in markdown and may carry inline
// code (`F13 — \`$ref\` Navigation & Hover`). Components render them as plain
// text, so without this the backticks show literally. Only inline code is
// recognised — anything else stays text.

export interface InlineSegment {
  code: boolean
  text: string
}

/** Split text on single-backtick code spans; an unpaired backtick stays text. */
export function splitInlineCode(text: string): InlineSegment[] {
  const out: InlineSegment[] = []
  const re = /`([^`]+)`/g
  let last = 0
  for (const m of text.matchAll(re)) {
    if (m.index > last) { out.push({ code: false, text: text.slice(last, m.index) }) }
    out.push({ code: true, text: m[1] })
    last = m.index + m[0].length
  }
  if (last < text.length) { out.push({ code: false, text: text.slice(last) }) }
  return out
}

const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** HTML for places that only take markup strings (VitePress sidebar labels,
 *  which it renders with v-html). Every segment is escaped. */
export function inlineCodeHtml(text: string): string {
  return splitInlineCode(text)
    .map((s) => (s.code ? `<code>${escapeHtml(s.text)}</code>` : escapeHtml(s.text)))
    .join('')
}

/** Plain text for places that cannot hold markup (tooltips, SVG <title>). */
export function plainInlineCode(text: string): string {
  return splitInlineCode(text).map((s) => s.text).join('')
}
