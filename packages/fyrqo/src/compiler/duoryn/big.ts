/** `BigInt`: whole numbers of any size, which are a `Decimal` in Duoryn. */

import type { Comparison, MathOperator } from '../targets/operators.ts'
import { BIG, FLAG, type Type, typeText } from '../targets/types.ts'
import type { Code } from './code.ts'
import type { HelperName } from './helpers.ts'
import type { Printer } from './print.ts'
import { DUORYN } from './rules.ts'
import { there } from './values.ts'

const isBig = (code: Code): boolean => code.type.is === 'big'

/** `1n` */
export const bigLiteral = (p: Printer, digits: string): Code => {
  p.typed(BIG)
  return { code: `decimal(${digits})`, type: BIG }
}

/** Those that may have no result: JavaScript then throws, and answers the request. */
const THROWS: Readonly<Partial<Record<MathOperator, HelperName>>> = {
  '/': 'js_big_over',
  '%': 'js_big_rest',
  '**': 'js_big_power',
  '<<': 'js_big_left',
  '>>': 'js_big_right',
  '&': 'js_big_and',
  '|': 'js_big_or',
  '^': 'js_big_xor',
}

/** A calculation with two of them, or `undefined` where neither side is one. */
export function bigMath(
  p: Printer,
  operator: MathOperator,
  left: Code,
  right: Code,
): Code | undefined {
  if (!isBig(left) && !isBig(right)) return undefined
  // `~n`
  if (operator === '^' && isBig(left) && right.whole === '(-1)')
    return { code: `(-${left.code} - decimal(1))`, type: BIG }
  const other = isBig(left) ? right : left
  if (!isBig(other)) p.refuse(DUORYN.numbersOnly(typeText(there(p, other).type)))
  if (operator === '+' || operator === '-' || operator === '*')
    return { code: `(${left.code} ${operator} ${right.code})`, type: BIG }
  const done = written(operator, left.code, right.code)
  if (done !== undefined) return bigLiteral(p, done)
  const helper = THROWS[operator]
  if (!helper) return p.refuse(DUORYN.builtin(`\`${operator}\` of BigInts`))
  return { code: p.cut(p.js(helper, left.code, right.code)), type: BIG }
}

/** What two that the code writes down give, such as `10n ** 18n`, or `undefined` when JavaScript throws. */
function written(operator: MathOperator, left: string, right: string): string | undefined {
  const [a, b] = [left, right].map((code) => /^decimal\((-?\d+)\)$/.exec(code)?.[1])
  if (a === undefined || b === undefined) return undefined
  const [x, y] = [BigInt(a), BigInt(b)]
  if (operator === '**' && y >= 0n && y < 1000n) return String(x ** y)
  if (operator === '&') return String(x & y)
  if (operator === '|') return String(x | y)
  if (operator === '^') return String(x ^ y)
  if (y === 0n) return undefined
  return operator === '/' ? String(x / y) : operator === '%' ? String(x % y) : undefined
}

const ORDER: ReadonlySet<string> = new Set(['<', '>', '<=', '>='])

/** `a < b` where one side is one: the other may be a whole number. */
export function bigOrder(
  p: Printer,
  operator: Comparison,
  left: Code,
  right: Code,
): Code | undefined {
  if (!ORDER.has(operator) || (!isBig(left) && !isBig(right))) return undefined
  const [a, b] = [left, right].map((code) => {
    if (isBig(code)) return code.code
    if (code.whole) return `decimalOf(${code.whole})`
    return p.refuse(DUORYN.otherKinds(typeText(left.type), typeText(right.type)))
  })
  return { code: `(${a} ${operator} ${b})`, type: FLAG }
}

/** `BigInt(value)` */
export function bigOf(p: Printer, code: Code): Code {
  there(p, code)
  p.typed(BIG)
  const from = (type: Type): string => {
    if (type.is === 'big') return code.code
    if (code.whole) return `decimalOf(${code.whole})`
    if (type.is === 'number') return p.cut(p.js('js_big_number', code.code))
    if (type.is === 'text') return p.cut(p.js('js_big_text', code.code))
    if (type.is === 'flag') return `(if ${code.code} { decimal(1) } else { decimal(0) })`
    return p.refuse(DUORYN.asText(typeText(type)))
  }
  return { code: from(code.type), type: BIG }
}
