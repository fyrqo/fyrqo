/** The positions in texts, which JavaScript counts in units of UTF-16 (`text-helpers.ts`). */

import type { Value } from '../targets/form.ts'
import { maybe, TEXT } from '../targets/types.ts'
import type { Code } from './code.ts'
import { perhaps } from './hooks.ts'
import type { Printer } from './print.ts'
import { there } from './values.ts'
import { wholeNumber } from './whole.ts'

const METHODS = new Set([
  'at',
  'charAt',
  'endsWith',
  'includes',
  'indexOf',
  'lastIndexOf',
  'slice',
  'startsWith',
  'substring',
])
const LOOPS = new Set(['each', 'loop', 'sort', 'while'])

/** The variable that `form` asks for a position or its length. */
function askedIn(form: object): unknown {
  const op: unknown = Reflect.get(form, 'op')
  const name: unknown = Reflect.get(form, 'name')
  const on: unknown = Reflect.get(form, 'on')
  if (op === 'item' || (op === 'field' && name === 'length')) return Reflect.get(form, 'of')
  if (op !== 'method' || typeof on !== 'object' || on === null) return undefined
  return METHODS.has(String(name)) ? Reflect.get(on, 'value') : undefined
}

const placeOf = (form: unknown): string | undefined => {
  const place: unknown = typeof form === 'object' && form ? Reflect.get(form, 'place') : undefined
  return typeof place === 'object' && place ? String(Reflect.get(place, 'name')) : undefined
}

/**
 * The variables that a loop in `form` asks for positions and that keep their value. Such a text is counted once, before
 * the loop: at each turn it would take the time of all of it.
 */
export function countedOnce(form: unknown): ReadonlySet<string> {
  const [asked, set] = [new Set<string>(), new Set<string>()]
  const walk = (part: unknown, inside: boolean): void => {
    if (typeof part !== 'object' || part === null) return
    const op = String(Reflect.get(part, 'op'))
    const name = inside ? placeOf(askedIn(part)) : undefined
    if (name !== undefined) asked.add(name)
    if (op === 'set') set.add(placeOf(part) ?? '')
    for (const one of Object.values(part)) walk(one, inside || LOOPS.has(op))
  }
  walk(form, false)
  return new Set([...asked].filter((name) => !set.has(name)))
}

/** Whether a text has only ASCII, so that no cut goes through a character. */
export const isPlain = (value: string): boolean => /^\p{ASCII}*$/u.test(value)

/** A text with its units. */
export function unitsOf(p: Printer, { code, units, plain }: Code): string {
  return units ?? p.js(plain ? 'js_plain' : 'js_units', code)
}

/** `text.length` */
export function lengthOf(p: Printer, { code, units, plain }: Code): Code {
  if (units) return wholeNumber(`${units}.size`)
  return wholeNumber(plain ? `${code}.len` : p.js('js_length', code))
}

/** `text[index]`. `compared`: with what no half of a character equals (`isNoHalf`). */
export function letterOf(p: Printer, on: Code, index: Code, compared: boolean): Code {
  const units = unitsOf(p, on)
  const at = index.whole ?? p.js('js_position', index.code)
  const type = maybe(TEXT, 'undefined')
  if (on.plain && !compared) return { code: p.js('js_seen', units, at), type, plain: true }
  if (!compared) return { code: p.cut(p.js('js_letter', units, at)), type }
  return { code: p.js('js_seen', units, at), type, unit: () => p.js('js_unit', units, at) }
}

/** The text between two positions. */
export function cutOf(p: Printer, on: Code, from: string, to: string): Code {
  const units = unitsOf(p, on)
  if (on.plain) return { code: p.js('js_part', units, from, to), type: TEXT, plain: true }
  return { code: p.cut(p.js('js_cut', units, from, to)), type: TEXT }
}

/**
 * Whether half of a character compares to the written `value` as what replaces it does. A text whose first unit stands
 * before those of halves is another one than both, and an earlier one. Nothing of a text is `undefined` or `null`.
 */
const isNoHalf = (value: Value): boolean =>
  value.op === 'undefined' ||
  value.op === 'null' ||
  (value.op === 'text' && !(value.value.charCodeAt(0) >= 0xd800))

/** One side of a comparison with `other`. */
export function side(p: Printer, value: Value, other: Value, loose: boolean): Code {
  if (value.op === 'item' && isNoHalf(other)) return p.compared(value)
  // `ctx.locals.name === undefined`. Whether one that may be `null` is, only its own type says.
  if (other.op === 'undefined' || (other.op === 'null' && loose)) return perhaps(p, value)
  return p.value(value)
}

/** Whether the letter `code` is the written `value`, by its unit alone. */
export function isLetter({ unit }: Code, value: Value): string | undefined {
  const one = value.op === 'text' && value.value.length === 1
  return one && unit ? `(${unit()} == ${value.value.charCodeAt(0)})` : undefined
}

/** `a < b` of two texts. One that is `undefined` is neither below nor above another. */
export function ordered(p: Printer, operator: string, a: Code, b: Code): string {
  const known = (code: Code, then: (value: Code) => string): string =>
    code.type.is === 'maybe' && code.type.empty === 'undefined'
      ? p.match(code, then, 'false')
      : then(there(p, code))
  return known(a, (x) => known(b, (y) => `(${p.js('js_order', x.code, y.code)} ${operator} 0)`))
}
