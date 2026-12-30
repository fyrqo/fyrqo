/** Writes what is calculated with variables that hold nothing but numbers (`counting.ts`) as numbers of Rust. */

import type { Place, Value } from '../targets/form.ts'
import {
  type Assignment,
  BIT_OPERATORS,
  type Comparison,
  type MathOperator,
  operatorIn,
} from '../targets/operators.ts'
import { COMPARISONS, lent, receiver, refer, rust, rustNum, rustStr } from './print.ts'

export const V = 'fyrqo::Value'

/** The functions of the runtime that calculate as JavaScript does. */
export const MATH: Readonly<Record<MathOperator, string>> = {
  '+': 'add',
  '-': 'sub',
  '*': 'mul',
  '/': 'div',
  '%': 'rem',
  '**': 'math::pow',
  '&': 'bitwise::and',
  '|': 'bitwise::or',
  '^': 'bitwise::xor',
  '<<': 'bitwise::left',
  '>>': 'bitwise::right',
  '>>>': 'bitwise::right_unsigned',
}

/** Those that Rust calculates with as JavaScript does, by the same name. */
const SAME = /^(floor|ceil|trunc|sqrt|abs|a?(sin|cos|tan)|(sin|cos|tan)h|cbrt|exp|log2|log10)$/

/** The functions that give a number of anything. */
const NUMBERS = /^(Math\..+|Number|(Number\.)?parse(Int|Float)|(Date|performance)\.now)$/

/** The function of `Math` that `value` calls, when it calls one. */
const mathOf = (value: Value): string | undefined =>
  value.op === 'builtin' && value.args.length > 0 ? /^Math\.(.+)/.exec(value.name)?.[1] : undefined

/** Whether `value` is worked out from a variable that is a number in Rust. */
export function hasCounter(value: Value): boolean {
  switch (value.op) {
    case 'name':
      return value.place.is === 'number'
    case 'math':
      // A `+` with a side that may be text joins texts.
      return value.operator === '+'
        ? isNumber(value.left) && isNumber(value.right) && eitherHas(value)
        : eitherHas(value) || [value.left, value.right].some(isCounted)
    case 'compare':
      return eitherHas(value)
    case 'unary':
      return value.operator === '-' && hasCounter(value.value)
    case 'choice':
      return (
        isNumber(value) &&
        (testsCounter(value.test) || [value.then, value.otherwise].some(hasCounter))
      )
    case 'builtin':
      return (
        SAME.test(mathOf(value) ?? '') && value.args.length === 1 && value.args.some(hasCounter)
      )
    default:
      return false
  }
}

/** Whether a loop has found out which number `value` is taken for. */
const isCounted = (value: Value): boolean => value.op === 'name' && value.counted !== undefined

const eitherHas = ({ left, right }: { left: Value; right: Value }): boolean =>
  hasCounter(left) || hasCounter(right)

/** Whether `value` is a number whatever happens. */
function isNumber(value: Value): boolean {
  switch (value.op) {
    case 'number':
    case 'position':
      return true
    case 'name':
      return value.place.is === 'number'
    case 'math':
      return value.operator !== '+' || (isNumber(value.left) && isNumber(value.right))
    case 'unary':
      return value.operator === '-' || value.operator === '+'
    case 'choice':
      return isNumber(value.then) && isNumber(value.otherwise)
    case 'field':
      return value.name === 'length' && (value.known === 'list' || value.known === 'text')
    default:
      return value.op === 'builtin' && NUMBERS.test(value.name)
  }
}

/** The `f64` that JavaScript takes `value` for where it calculates with it. */
export function counted(value: Value): string {
  switch (value.op) {
    case 'number':
      return rustNum(value.value)
    case 'math':
      if (value.operator === '+' && !hasCounter(value)) break
      return calculated(value.operator, value.left, value.right)
    case 'unary':
      if (value.operator === '-') return `(-${counted(value.value)})`
      break
    case 'choice':
      return `(if ${truth(value.test)} { ${counted(value.then)} } else { ${counted(value.otherwise)} })`
    case 'name':
      if (value.place.is === 'number') return value.place.name
      if (value.counted) return value.counted
      break
    case 'field':
      if (value.items && value.name === 'length') return `${value.items}.count()?`
      break
    case 'builtin': {
      const [of] = value.args
      if (of && hasCounter(value)) return `f64::${mathOf(value)}(${counted(of)})`
    }
  }
  return `${lent(value) ?? receiver(value).code}.to_number()`
}

function calculated(operator: MathOperator, left: Value, right: Value): string {
  const [a, b] = [counted(left), counted(right)]
  if (operator === '%')
    return `fyrqo::js::${isWhole(left) && isWhole(right) ? 'whole_remainder' : 'remainder'}(${a}, ${b})`
  if (operatorIn(BIT_OPERATORS, operator))
    return `fyrqo::js::${MATH[operator]}(&${V}::Number(${a}), &${V}::Number(${b})).to_number()`
  return operator === '**' ? `fyrqo::js::math::power(${a}, ${b})` : `(${a} ${operator} ${b})`
}

/** Whether `value` is a whole number that 64 bits hold, and never `-0`. */
const isWhole = (value: Value): boolean =>
  value.op === 'number'
    ? Number.isSafeInteger(value.value) && !Object.is(value.value, -0)
    : value.op === 'name' && value.place.is === 'number' && value.place.whole

/** How Rust compares two numbers, `NaN` included. */
const ORDER: Readonly<Record<Comparison, string>> = {
  '===': '==',
  '!==': '!=',
  '==': '==',
  '!=': '!=',
  '<': '<',
  '>': '>',
  '<=': '<=',
  '>=': '>=',
}

/** The `bool` that a comparison gives. */
export function compared({ operator, left, right }: Extract<Value, { op: 'compare' }>): string {
  const numbers = [left, right].filter(isNumber).length
  // `<` takes both sides for numbers as soon as one is none that it could compare as text.
  const counts = numbers === 2 || (numbers === 1 && /^[<>]/.test(operator))
  if (counts && [left, right].some((side) => hasCounter(side) || isCounted(side)))
    return `(${counted(left)} ${ORDER[operator]} ${counted(right)})`
  const text = right.op === 'text' ? right.value : undefined
  if (text !== undefined && /^[!=]==$/.test(operator)) {
    const not = operator === '!==' ? '!' : ''
    if (left.op === 'item' && left.items && hasCounter(left.index))
      return `${not}${left.items}.is(${counted(left.index)}, ${rustStr(text)})?`
    const held = lent(left)
    if (held) return `${not}${held.replace(/^&/, '')}.is_text(${rustStr(text)})`
  }
  return `${COMPARISONS[operator]}(${refer(left)}, ${refer(right)})`
}

/** The `bool` that JavaScript takes `value` for in a test. */
export function truth(value: Value): string {
  if (value.op === 'compare') return compared(value)
  if (hasCounter(value)) return `fyrqo::js::is_true(${counted(value)})`
  if (value.op === 'logical' && value.operator !== '??' && testsCounter(value))
    return `(${truth(value.left)} ${value.operator} ${truth(value.right)})`
  if (value.op === 'unary' && value.operator === '!' && testsCounter(value.value))
    return `!${truth(value.value)}`
  return `${rust(value)}.truthy()`
}

/** Whether a test asks for a variable that is a number in Rust. */
function testsCounter(value: Value): boolean {
  if (value.op === 'logical')
    return value.operator !== '??' && (testsCounter(value.left) || testsCounter(value.right))
  if (value.op === 'unary' && value.operator === '!') return testsCounter(value.value)
  return hasCounter(value)
}

/** `i = value`, `i += value` and the like, of such a variable. */
export function setNumber(
  place: Place & { is: 'number' },
  operator: Assignment | undefined,
  value: Value,
): string {
  if (operator === '??' || operator === '||' || operator === '&&')
    throw new Error(`[fyrqo] \`${operator}=\` does not count.`)
  if (operator === undefined) return `${place.name} = ${counted(value)};`
  const now: Value = { op: 'name', place, changes: true, at: 0 }
  return `${place.name} = ${calculated(operator === '++' ? '+' : operator, now, value)};`
}
