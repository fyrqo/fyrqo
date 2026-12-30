/** What `+`, `%`, `**`, `&` and the like make of two values. */

import {
  BIT_OPERATORS,
  type BitOperator,
  type MathOperator,
  operatorIn,
} from '../targets/operators.ts'
import { NUMBER, TEXT } from '../targets/types.ts'
import { bigMath } from './big.ts'
import type { Code } from './code.ts'
import type { HelperName } from './helpers.ts'
import type { Printer } from './print.ts'
import { DUORYN } from './rules.ts'
import { asText, numeric } from './values.ts'
import { literalNumber, wholeRest, wholeSum } from './whole.ts'

export function math(p: Printer, operator: MathOperator, left: Code, right: Code): Code {
  // With `null` on one side, JavaScript adds numbers unless the other one is a text.
  if (operator === '+' && (left.type.is === 'text' || right.type.is === 'text'))
    return { code: `(${asText(p, left)} + ${asText(p, right)})`, type: TEXT }
  // It adds the text of a date, in the zone of the server.
  if (operator === '+')
    for (const { type } of [left, right]) if (type.is === 'date') p.refuse(DUORYN.asText('Date'))
  const big = bigMath(p, operator, left, right)
  if (big) return big
  if (operator === '**') return power(p, left, right)
  const bits = operatorIn(BIT_OPERATORS, operator)
  if (bits) return { code: p.js(BITS[bits], numeric(p, left), numeric(p, right)), type: NUMBER }
  const whole = operator === '%' ? wholeRest(p, left, right) : wholeSum(operator, left, right)
  if (whole) return whole
  return { code: `(${numeric(p, left)} ${operator} ${numeric(p, right)})`, type: NUMBER }
}

/** `a ** b`: with whole numbers it is exact as far as they are. All else is JavaScript's own way to round. */
export function power(p: Printer, base: Code, by: Code): Code {
  const [a, b] = [numeric(p, base), numeric(p, by)]
  if (isNumeral(a) && isNumeral(b)) return literalNumber(Number(a) ** Number(b))
  return { code: p.cut(p.js('js_power', a, b)), type: NUMBER }
}

/** Whether the code is a number that is written down. */
const isNumeral = (code: string): boolean => /^\d+(\.\d+)?$/.test(code)

const BITS: Readonly<Record<BitOperator, HelperName>> = {
  '&': 'js_and',
  '|': 'js_or',
  '^': 'js_xor',
  '<<': 'js_left',
  '>>': 'js_right',
  '>>>': 'js_right_unsigned',
}
