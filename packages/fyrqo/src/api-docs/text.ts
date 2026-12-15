/**
 * Text for the page: every string from a document is escaped. Descriptions (CommonMark in OpenAPI) get a safe subset:
 * paragraphs, line breaks, `code`, **bold**, *emphasis* and links to `http(s)`, relative and `#` addresses only.
 */
import { escapeHtml } from '#config/text'

/** Any value as escaped text. */
export const esc = (v: unknown): string =>
  escapeHtml(typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v))

/** A link target that can't run script: `http(s):`, `mailto:`, a path, a query or a fragment. */
const SAFE_URL = /^(?:https?:\/\/|mailto:|\/(?!\/)|\.{1,2}\/|#|\?)/i

/** An address for `href`: a safe one as it is, anything else (`javascript:`, `data:`) as `#`. */
export const safeHref = (url: string): string =>
  SAFE_URL.test(url) || /^[\w.~-]+(?:\/|$)/.test(url) ? url : '#'

/** One line of a description: escaped, then the inline marks. */
function inline(text: string): string {
  const codes: string[] = []
  // Code spans first, so nothing inside them is read as a mark. They wait behind a private-use character, which
  // the text can't hold: it is removed first.
  let out = esc(text.replaceAll('\uE000', '')).replace(/`([^`]+)`/g, (_, c: string) => {
    codes.push(`<code>${c}</code>`)
    return `\uE000${codes.length - 1}\uE000`
  })
  out = out
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*([^*\s][^*]*)\*(?!\w)/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label: string, url: string) => {
      // The address is already escaped; `&amp;` reads back as `&` in an attribute.
      const raw = url.replace(/&amp;/g, '&')
      return SAFE_URL.test(raw) ? `<a href="${url}">${label}</a>` : m
    })
  return out.replace(/\uE000(\d+)\uE000/g, (_, i: string) => codes[Number(i)] ?? '')
}

/** A description as paragraphs; `''` for none. */
export function prose(text: unknown, className?: string): string {
  if (typeof text !== 'string' || text.trim() === '') return ''
  const cls = className ? ` class="${className}"` : ''
  return text
    .trim()
    .split(/\n\s*\n/)
    .map((p) => `<p${cls}>${p.split('\n').map(inline).join('<br>')}</p>`)
    .join('')
}

/** JSON for a `<pre>`: two-space indented, escaped. */
export const jsonBlock = (value: unknown): string => esc(JSON.stringify(value, null, 2) ?? 'null')

/** A value inside an attribute that holds JSON for the script (`data-security`). */
export const jsonAttr = (value: unknown): string => esc(JSON.stringify(value))
