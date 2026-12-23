/**
 * Mistakes that a browser keeps inside the stylesheet that has them, and that would spread here: the sheets of an app
 * are joined, so what one leaves open takes in the ones after it.
 */
import { relative } from 'node:path'
import { CSS_COMMENT, CSS_ESCAPE, CSS_LETTER, CSS_STRING, CSS_UNQUOTED } from './css-tokens.ts'

/** Brackets, and what can hold some that are text: comments, strings, escapes, addresses without quotes. */
const PIECE = new RegExp(
  [
    `(${CSS_COMMENT})|(${CSS_STRING})|${CSS_ESCAPE}`,
    String.raw`(?<!${CSS_LETTER})(url\(\s*(?!["'\s])${CSS_UNQUOTED})`,
    `(@import)(?!${CSS_LETTER})`,
    String.raw`[()[\]{}]`,
  ].join('|'),
  'gi',
)
const PAIRS: Record<string, string> = { '{': '}', '(': ')', '[': ']' }

export const shown = (file: string): string => relative(process.cwd(), file)

/**
 * Stops at the first thing in the sheet `css` that is not closed, or that closes nothing. `header`: where its imports
 * end. An `@import` after that is one that browsers skip.
 */
export function checkCss(css: string, file: string, header: number): void {
  const place = (at: number): string => `${shown(file)}:${css.slice(0, at).split('\n').length}`
  const fail = (at: number, what: string): never => {
    throw new Error(`${place(at)}: ${what}. The styles after it would be lost, in other files too.`)
  }
  const open: { mark: string; at: number }[] = []
  const unclosed = (at: number, mark: string): never =>
    fail(at, `"${mark}" has no "${PAIRS[mark]}"`)
  for (const { 0: mark, 1: comment, 2: string, 3: url, 4: rule, index } of css.matchAll(PIECE)) {
    const last = open.at(-1)
    if (comment) {
      if (comment.length < 4 || !comment.endsWith('*/')) fail(index, 'this comment has no "*/"')
    } else if (string) {
      // One that a line break ends costs its own declaration alone.
      if (string.length < 2 || !['\n', '\r', '\f', string[0]].includes(string.at(-1)))
        fail(index, 'this text has no quote at its end')
    } else if (url) {
      if (!url.endsWith(')')) unclosed(index + 3, '(')
    } else if (rule) {
      if (index >= header && !last)
        console.warn(
          `[fyrqo] ${place(index)}: browsers skip an @import that comes after other rules. Move it to the top of the file.`,
        )
    } else if (PAIRS[mark]) open.push({ mark, at: index })
    else if (last && PAIRS[last.mark] === mark) open.pop()
    else if (mark === '}') {
      if (last) unclosed(last.at, last.mark)
      fail(index, '"}" ends no block')
    }
  }
  const last = open.at(-1)
  if (last) unclosed(last.at, last.mark)
}
