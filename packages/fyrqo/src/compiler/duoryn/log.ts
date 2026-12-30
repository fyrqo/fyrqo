/**
 * `console.log(…)` and its like in Duoryn. A line waits for the answer (`says` in `server/lines.duo`): where the
 * JavaScript has to take over, it runs the code from its start and writes the line itself.
 */
import type { Value } from '../targets/form.ts'
import type { Type } from '../targets/types.ts'
import { type Code, NOTHING } from './code.ts'
import { jsonOfItem } from './json.ts'
import { text } from './names.ts'
import type { Printer } from './print.ts'
import { DUORYN } from './rules.ts'
import { asText, type Of } from './values.ts'
import { wholeText } from './whole.ts'

const NONE: Type = { is: 'nothing', empty: 'undefined' }

/** A value in a line: an object or a list is its JSON, as on the Rust server. */
function shown(p: Printer, code: Code): string {
  // The text of an error is what it says, behind its name.
  if (code.type.is === 'error')
    return `(${p.js('js_error_name', code.code)} + ": " + ${p.js('js_message', code.code)})`
  switch (code.type.is) {
    case 'record':
    case 'list':
    case 'table':
    case 'date':
    case 'json':
      return jsonOfItem(p, code)
    case 'maybe':
      return p.which(code, (value) => shown(p, value), text(code.type.empty))
    default:
      return asText(p, code)
  }
}

/** What a place such as `%s` in the first text stands for, or none when the text has to stay as it is. */
function placed(p: Printer, kind: string, code: Code): string | undefined {
  if (kind === 'j' || kind === 'o' || kind === 'O') return jsonOfItem(p, code)
  if (kind === 's') return shown(p, code)
  if (kind === 'f' && code.type.is === 'number') return shown(p, code)
  if ((kind === 'd' || kind === 'i') && code.type.is === 'number' && code.whole)
    return wholeText(code.whole)
  return undefined
}

/** The parts of a first text with places for the values behind it, of which it takes some. */
function filled(p: Printer, first: string, rest: Code[]): string[] {
  const parts: string[] = []
  let at = 0
  for (const found of first.matchAll(/%(.)/g)) {
    const [all, kind = ''] = found
    const [value] = rest
    if (kind === '%') parts.push(text(`${first.slice(at, found.index)}%`))
    else if (!/[sdifjoO]/.test(kind) || !value) continue
    else {
      const is = placed(p, kind, value) ?? p.refuse(DUORYN.builtin(`console with \`${all}\` here`))
      parts.push(text(first.slice(at, found.index)), is)
      rest.shift()
    }
    at = found.index + all.length
  }
  return [...parts, text(first.slice(at))].filter((part) => part !== '""')
}

/** Joined with a space between each two. */
const line = (words: readonly string[]): string => (words.length ? words.join(' + " " + ') : '""')

export function logged(p: Printer, { to, args, at }: Of<'log'>): Code {
  p.here = at
  if (!p.around.outside || !p.gives) p.refuse(DUORYN.builtin('console here'))
  const [first, ...others] = args
  const isFilled = first?.op === 'text' && others.length > 0 && first.value.includes('%')
  const codes = (isFilled ? others : args).map((arg: Value) => p.value(arg))
  const start = isFilled ? filled(p, first.value, codes) : []
  const words = [
    ...(start.length ? [start.length === 1 ? start.join('') : `(${start.join(' + ')})`] : []),
    ...codes.map((code) => shown(p, code)),
  ]
  const call = `says(${to === 'err'}, ${line(words)})`
  return { code: p.block([call], NOTHING), type: NONE }
}
