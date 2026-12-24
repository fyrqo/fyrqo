/**
 * Mistakes that a browser keeps inside the stylesheet that has them, and that would spread here: the sheets of an app
 * are joined, so what one leaves open takes in the ones after it.
 */
import { relative } from 'node:path'
import {
  CSS_COMMENT,
  CSS_ESCAPE,
  CSS_LETTER,
  CSS_STRING,
  CSS_UNQUOTED,
  skipBlank,
} from './css-tokens.ts'
import { installed } from './dev-packages.ts'
import { warnOnce } from './warn-once.ts'

/** Brackets, and what can hold some that are text: comments, strings, escapes, addresses without quotes. */
const PIECE = new RegExp(
  [
    `(${CSS_COMMENT})|(${CSS_STRING})|${CSS_ESCAPE}`,
    String.raw`(?<!${CSS_LETTER})(url\(\s*(?!["'\s])${CSS_UNQUOTED})`,
    `(@import)(?!${CSS_LETTER})`,
    String.raw`[()[\]{};]`,
  ].join('|'),
  'gi',
)
const PAIRS: Record<string, string> = { '{': '}', '(': ')', '[': ']' }

export const shown = (file: string): string => relative(process.cwd(), file)

/**
 * The sheet `css` with an end that nothing after it can go on from. A browser ends the last statement with the file:
 * `@layer a, b` needs no `;` there, and a selector without a block is no rule.
 *
 * Stops at the first thing that is not closed, or that closes nothing. In a sheet of a package, which the app cannot
 * repair, that is a warning, and the end of the file closes it, as in a browser. `header`: where the imports end. An
 * `@import` from there on is one that browsers skip.
 */
export function closeCss(css: string, file: string, header: number): string {
  const place = (at: number): string => `${shown(file)}:${css.slice(0, at).split('\n').length}`
  let told = false
  const mistake = (at: number, what: string): void => {
    if (told) return
    told = true
    if (!installed.test(file))
      throw new Error(
        `${place(at)}: ${what}. The styles after it would be lost, in other files too.`,
      )
    warnOnce(
      file,
      `${place(at)}: ${what}. The styles after it in this file can be lost, as in a browser. The mistake is the package's, so the build goes on.`,
    )
  }
  const open: { mark: string; at: number }[] = []
  const unclosed = (at: number, mark: string): void =>
    mistake(at, `"${mark}" has no "${PAIRS[mark]}"`)
  let out = ''
  let copied = 0
  /** Where the last statement outside all blocks starts, and what closes a text or a comment that is its end. */
  let statement = 0
  let end = ''
  for (const { 0: mark, 1: comment, 2: string, 3: url, 4: rule, index } of css.matchAll(PIECE)) {
    const last = open.at(-1)
    if (comment) {
      if (comment.length >= 4 && comment.endsWith('*/')) continue
      mistake(index, 'this comment has no "*/"')
      end = '*/'
    } else if (string) {
      // One that a line break ends costs its own declaration alone.
      if (string.length > 1 && ['\n', '\r', '\f', string[0]].includes(string.at(-1))) continue
      mistake(index, 'this text has no quote at its end')
      end = string.charAt(0)
    } else if (url) {
      if (url.endsWith(')')) continue
      unclosed(index + 3, '(')
      end = ')'
    } else if (rule) {
      const why =
        index > header
          ? 'an @import that comes after other rules. Move it to the top of the file.'
          : 'this @import. Put quotes around its path.'
      if (index >= header && !last) warnOnce(file, `${place(index)}: browsers skip ${why}`)
    } else if (mark === ';') {
      if (!last && css[skipBlank(css, statement)] === '@') statement = index + 1
    } else if (PAIRS[mark]) open.push({ mark, at: index })
    else if (last && PAIRS[last.mark] === mark) {
      open.pop()
      if (mark === '}' && !open.length) statement = index + 1
    } else if (mark === '}') {
      if (last) unclosed(last.at, last.mark)
      else {
        mistake(index, '"}" ends no block')
        // It costs the rule after it, as any mark there. This one would also end the layer the sheet is imported in.
        out += `${css.slice(copied, index)})`
        copied = index + 1
      }
    }
  }
  const [first] = open
  const last = open.at(-1)
  if (last) unclosed(last.at, last.mark)
  end += open.reduceRight((marks, { mark }) => marks + PAIRS[mark], '')
  const start = skipBlank(css, statement)
  if (start < css.length && first?.mark !== '{') end += css[start] === '@' ? ';' : '{}'
  // A `\` at the end stands for nothing. It must not take in what follows it.
  const cut = /(?<!\\)\\(?:\\\\)*$/.test(css) ? css.length - 1 : css.length
  return out + css.slice(copied, cut) + end
}
