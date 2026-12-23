/**
 * The pieces of a stylesheet that hold text (CSS Syntax 3, §4.3), as sources of regular expressions. Whatever reads
 * CSS here steps over them whole, so a quote or a parenthesis in a class name (Tailwind writes `.content-\[\'\'\]`)
 * is never taken for the start of a string. Each piece matches a text in one way only: a match that fails later on
 * has nothing to try again.
 */

/** `plain*` with `escaped` parts between, unrolled: embedded font data is one step, not one per character. */
const run = (plain: string, escaped: string): string => `${plain}*(?:${escaped}${plain}*)*`

const DIGIT = String.raw`[\da-fA-F]`
/** Up to six hex digits, and the space or line break that ends them. */
const HEX = String.raw`(?:${DIGIT}{6}|${DIGIT}{1,5}(?!${DIGIT}))(?:\r\n|\s|(?!\s))`
/** `\` and what it stands for: hex digits, or any other character. */
export const CSS_ESCAPE = String.raw`\\(?:${HEX}|[^\da-fA-F\r\n\f])`

/** Up to its quote. Without one, a string ends at the line break; a break after `\` belongs to it. */
const string = (quote: string): string =>
  quote +
  run(String.raw`[^${quote}\\\r\n\f]`, String.raw`\\(?:${HEX}|\r\n|[^\da-fA-F]|$)`) +
  String.raw`(?:${quote}|\r\n|[\r\n\f]|$)`
export const CSS_STRING = `(?:${string('"')}|${string("'")})`

export const CSS_COMMENT = String.raw`\/\*${run('[^*]', String.raw`\*(?!\/)`)}(?:\*\/|$)`

/** A character of a name: `image-set`, `--größe`. */
export const CSS_LETTER = String.raw`[-\w\u0080-\uffff]`
export const CSS_NAME = `(?:${CSS_LETTER}|${CSS_ESCAPE})${run(CSS_LETTER, CSS_ESCAPE)}`

/** The reference in a `url()` without quotes. Spaces, quotes and parentheses in it have to be escaped. */
export const CSS_BARE_URL = run(String.raw`[^\s"'()\\]`, CSS_ESCAPE)
/** Up to the parenthesis that ends a `url(` without quotes, right or wrong. */
export const CSS_UNQUOTED = String.raw`[^\\)]*(?:\\[\s\S][^\\)]*)*\)?`
/** A whole `url()`. Its groups are the arguments of `cssText`. */
export const CSS_URL = String.raw`url\(\s*(?:(${CSS_STRING})|(${CSS_BARE_URL}))\s*\)`

/** Past whitespace and comments. */
export function skipBlank(text: string, at: number): number {
  for (;;) {
    while (at < text.length && /\s/.test(text.charAt(at))) at++
    if (!text.startsWith('/*', at)) return at
    const end = text.indexOf('*/', at + 2)
    at = end < 0 ? text.length : end + 2
  }
}

const COMMENTS = new RegExp(`${CSS_STRING}|${CSS_COMMENT}`, 'g')

/** `css` with a space for each comment. */
export const withoutComments = (css: string): string =>
  css.replace(COMMENTS, (text) => (text.startsWith('/*') ? ' ' : text))

/** A name or a text with its escapes replaced by the characters they stand for. */
export function unescapeCss(text: string): string {
  return text.replace(
    /\\(?:([\da-f]{1,6})(?:\r\n|\s)?|\r\n|([\s\S])|$)/gi,
    (_escape, hex: string | undefined, char = '') => {
      if (hex === undefined) return /[\r\n\f]/.test(char) ? '' : char
      const code = Number.parseInt(hex, 16)
      // Zero, half a surrogate pair and numbers past the last character stand for the replacement character.
      const none = !code || (code >= 0xd800 && code <= 0xdfff) || code > 0x10ffff
      return String.fromCodePoint(none ? 0xfffd : code)
    },
  )
}

/** What a `CSS_STRING`, or else a `CSS_BARE_URL`, says. `undefined` for a string that a line break cut short. */
export function cssText(string?: string, bare?: string): string | undefined {
  if (!string) return bare === undefined ? undefined : unescapeCss(bare)
  const last = string.at(-1) ?? ''
  if (/[\r\n\f]/.test(last)) return undefined
  return unescapeCss(string.slice(1, string.length > 1 && last === string[0] ? -1 : undefined))
}
