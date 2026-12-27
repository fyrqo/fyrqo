/**
 * `:lang(a, b)` for Chrome, which knows only one language there and drops the rule without a word, or in `:is()` the
 * selector alone.
 */
import { CSS_COMMENT, CSS_ESCAPE, CSS_NAME, CSS_STRING, CSS_URL } from './css-tokens.ts'

const BLANK = String.raw`(?:\s|${CSS_COMMENT})*`
const ONE = `(?:${CSS_STRING}|${CSS_NAME})`
/** The languages of a list, or what can hold such a text and is none. */
const LANG = new RegExp(
  String.raw`${CSS_COMMENT}|${CSS_STRING}|${CSS_URL}|:lang\(${BLANK}(?<list>${ONE}(?:${BLANK},${BLANK}${ONE})+)${BLANK}\)|${CSS_ESCAPE}`,
  'gi',
)
const EACH = new RegExp(`${CSS_COMMENT}|(${ONE})`, 'g')

/** `css` with each list of languages as `:is(:lang(a), :lang(b))`, which means the same and is as specific. */
export function eachLang(css: string): string {
  if (!/:lang\([^)]*,/i.test(css)) return css
  return css.replace(LANG, (all, ...rest) => {
    const groups: unknown = rest.at(-1)
    const list = groups && typeof groups === 'object' && Reflect.get(groups, 'list')
    if (typeof list !== 'string') return all
    const each = [...list.matchAll(EACH)].flatMap(([, one]) => (one ? [`:lang(${one})`] : []))
    return `:is(${each.join(', ')})`
  })
}
