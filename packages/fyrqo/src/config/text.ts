/**
 * Small text and byte helpers every area uses: HTML escaping, hex, base64url, random ids and comparing secrets.
 * One copy each here; the Rust runtime has its own in `crates/fyrqo/src/random.rs` and `html.rs`, with the same
 * output.
 */

declare const __FYRQO_BROWSER__: true | undefined
const server = typeof __FYRQO_BROWSER__ === 'undefined'

const ESC: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

const MARKUP = /[&<>"']/
/** Up to this length reading the characters takes less time than starting the pattern does. */
const SHORT = 40

/** Escapes text for HTML (and XML) content and quoted attributes. */
export function escapeHtml(s: string): string {
  // A server escapes thousands of short texts for a page; a browser build leaves that out.
  let found = !server || s.length > SHORT ? MARKUP.test(s) : false
  if (server && s.length <= SHORT)
    for (let i = 0; i < s.length && !found; i++) {
      const c = s.charCodeAt(i)
      // `"`, `&`, `'`, `<`, `>`: letters come after all of them.
      found = c < 63 && (c === 34 || c === 38 || c === 39 || c === 60 || c === 62)
    }
  return found ? s.replace(/[&<>"']/g, (c) => ESC[c] ?? c) : s
}

const CHARS: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
}

/** The text behind what `escapeHtml` wrote. */
export const unescapeHtml = (html: string): string =>
  html.replace(/&(?:amp|lt|gt|quot|#39);/g, (e) => CHARS[e] ?? e)

/** The type of a `<script>` that holds JSON, which no browser runs. */
export const JSON_TYPE = /^application\/(?:ld\+)?json$/i

/** What would end an element whose text is no HTML, and what stands for it there, by what the element holds. */
export const KEPT_OUT = { json: ['<', '\\u003c'], style: ['</', '<\\/'] } as const

/** Whether a value of a document is language: it has a letter and is not an address. */
export const isLanguage = (text: string): boolean =>
  /\p{L}/u.test(text) && !/^(?:\/|(?:https?|mailto|tel|data):)/i.test(text)

/** The first items of a list for a message, and how many more there are: `/a, /b and 7 more`. */
export function firstOf(items: readonly string[], shown = 5): string {
  const more = items.length - shown
  return items.slice(0, shown).join(', ') + (more > 0 ? ` and ${more} more` : '')
}

/** Lowercase hex of bytes. */
export function toHex(bytes: ArrayBuffer | Uint8Array): string {
  let out = ''
  for (const b of bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))
    out += b.toString(16).padStart(2, '0')
  return out
}

/** Lowercase hex of `n` bytes from the platform's CSPRNG. */
export function randomHex(n: number): string {
  return toHex(crypto.getRandomValues(new Uint8Array(n)))
}

/** Base64url without padding (RFC 4648 §5), the same on both runtimes. */
export function base64url(bytes: Uint8Array): string {
  let s = ''
  // In slices: spreading a large array into one call overflows the stack.
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

/** The bytes of base64url text (padded or not), or `null` when it is not base64url. */
export function unbase64url(text: string): Uint8Array<ArrayBuffer> | null {
  try {
    return Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) =>
      c.charCodeAt(0),
    )
  } catch {
    return null
  }
}

/** Whether two secrets are equal, in time that depends only on their lengths (tokens, signatures). */
export function sameSecret(a: string, b: string): boolean {
  let diff = a.length ^ b.length
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1))
  return diff === 0
}

/** Escapes text so it reads as itself in an i18n message (`plural`: `#` too); `unescapeMessage` undoes it. */
export function escapeMessage(text: string, plural = false): string {
  return text.replace(plural ? /[\\{<#]/g : /[\\{<]/g, '\\$&')
}

/** The text of a message with no slots: its `\x` escapes read as `x`. */
export const unescapeMessage = (message: string): string => message.replace(/\\([\s\S])/g, '$1')

/** A style key as a CSS property: `fontSize` → `font-size`; custom properties (`--gap`) as written. */
export const cssProperty = (key: string): string =>
  key.startsWith('--') ? key : key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)

/**
 * `JSON.stringify` for a value written into an inline `<script>`: `<` (so `</script>` and `<!--` cannot end or change
 * the element), `>` and the line separators U+2028 and U+2029 become `\u` escapes. The same value once parsed, and the
 * same bytes as `JSON.stringify` for text without those characters.
 */
export function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(
    /[<>\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )
}

/** These booleans are words in HTML rather than presence-only attributes. */
export function booleanText(name: string): boolean {
  return /^aria-|^(?:draggable|spellcheck|contenteditable|writingsuggestions)$/i.test(name)
}

/**
 * Whether one listener on the document handles an event for every element (`$$event` handlers), so that all of them run
 * in the order of the tree. The others attach to their element. So do `touchstart` and `touchmove`: a browser ignores
 * `preventDefault()` in a touch listener on the document.
 */
export function delegated(event: string): boolean {
  return /^((before)?input|(dbl)?click|contextmenu|focus(in|out)|key(down|up)|(mouse|pointer)(down|move|out|over|up)|touchend)$/.test(
    event,
  )
}
