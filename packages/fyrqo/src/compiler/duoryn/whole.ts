/**
 * Whole numbers. JavaScript has one kind of number, which is a `Float` in Duoryn, and Duoryn counts, compares and finds
 * a place in a list faster with an `Int`. What is always a whole number has both: `code` as a `Float` and `whole` as an
 * `Int`. It is never `-0`, and always far below 2 ** 53, from where on the two kinds differ.
 */

import type { Step, Value } from '../targets/form.ts'
import type { Comparison, MathOperator } from '../targets/operators.ts'
import { NUMBER } from '../targets/types.ts'
import type { Code } from './code.ts'
import { number } from './names.ts'
import type { Printer } from './print.ts'

/** What code writes down. It leaves room for all that a program can count in years. */
const LARGEST = 2 ** 32
/** What a counter goes on by, and what is added to a whole number. */
const STEP = 2 ** 16

const isWhole = (value: number, largest: number): boolean =>
  Number.isInteger(value) && !Object.is(value, -0) && Math.abs(value) <= largest

/** `whole`, an `Int`, as a number of JavaScript. */
export const wholeNumber = (whole: string): Code => ({
  code: `toFloat(${whole})`,
  type: NUMBER,
  whole,
})

/** `whole`, an `Int`, as text. JSON has it the same way. */
export const wholeText = (whole: string): string => `intText(${whole})`

/** A number that the code writes down. */
export const literalNumber = (value: number): Code => ({
  code: number(value),
  type: NUMBER,
  whole: isWhole(value, LARGEST) ? (value < 0 ? `(${value})` : String(value)) : undefined,
})

const isStep = (whole: string): boolean =>
  /^\(?-?\d+\)?$/.test(whole) && Math.abs(Number(whole.replace(/[()]/g, ''))) <= STEP

/** `left + right` and `left - right` of whole numbers, one of which is small and written down. */
export function wholeSum(operator: MathOperator, left: Code, right: Code): Code | undefined {
  const [a, b] = [left.whole, right.whole]
  if ((operator !== '+' && operator !== '-') || !a || !b) return undefined
  return isStep(b) || (isStep(a) && operator === '+')
    ? wholeNumber(`(${a} ${operator} ${b})`)
    : undefined
}

/** `left % right` of whole numbers. */
export const wholeRest = (p: Printer, { whole: a }: Code, { whole: b }: Code): Code | undefined =>
  a && b ? { code: p.js('js_rest', a, b), type: NUMBER } : undefined

/** A comparison of whole numbers. */
export function wholeCompare(operator: Comparison, left: Code, right: Code): string | undefined {
  const same = operator === '===' ? '==' : operator === '!==' ? '!=' : operator
  return left.whole && right.whole ? `(${left.whole} ${same} ${right.whole})` : undefined
}

const smallNumber = (value: Value): boolean => value.op === 'number' && isWhole(value.value, STEP)

/** Whether `value` is `name + 1`. */
const goesOn = (value: Value, name: string): boolean =>
  value.op === 'math' &&
  (value.operator === '+' || value.operator === '-') &&
  value.left.op === 'name' &&
  value.left.place.is !== 'module' &&
  value.left.place.is !== 'constant' &&
  value.left.place.name === name &&
  smallNumber(value.right)

/** Whether a variable is still a whole number after the step, when it was one before. */
function counts({ operator, value }: Extract<Step, { op: 'set' }>, name: string): boolean {
  if (operator === undefined) return smallNumber(value) || goesOn(value, name)
  return (operator === '++' || operator === '+' || operator === '-') && smallNumber(value)
}

const isSet = (form: object): form is Extract<Step, { op: 'set' }> =>
  Reflect.get(form, 'op') === 'set'

/** The variables that get something else than the next whole number somewhere in `form`. */
export function notCounting(form: unknown, out = new Set<string>()): Set<string> {
  if (typeof form !== 'object' || form === null) return out
  if (isSet(form)) {
    const { place } = form
    if (place.is !== 'module' && place.is !== 'constant' && !counts(form, place.name))
      out.add(place.name)
  }
  for (const part of Object.values(form)) notCounting(part, out)
  return out
}

/** Whether a loop counts its items: `forEach` does, whose callback is its body. */
const hasIndex = (helpers: unknown): boolean =>
  typeof helpers === 'object' && helpers !== null && Reflect.get(helpers, 'index') !== undefined

/** The variables that the form gives another value inside of a callback. */
export function changedInside(form: unknown, inside = false, out = new Set<string>()): Set<string> {
  if (typeof form !== 'object' || form === null) return out
  const op: unknown = Reflect.get(form, 'op')
  // `op` of a view is that of the step around it.
  const isChange = op === 'set' || (op === undefined && Reflect.has(form, 'through'))
  const place: unknown = isChange && inside ? Reflect.get(form, 'place') : undefined
  if (typeof place === 'object' && place !== null) out.add(String(Reflect.get(place, 'name')))
  const calls = op === 'each' || (op === 'loop' && hasIndex(Reflect.get(form, 'helpers')))
  for (const part of Object.values(form)) changedInside(part, inside || calls, out)
  return out
}
