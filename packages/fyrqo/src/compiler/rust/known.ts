/**
 * What the Rust build knows of a value before the code runs. Where it knows that the value is there, reading a member
 * needs no check, and where it knows the kind, a method can be called straight away. Everything else is checked when
 * the code runs, and throws where JavaScript throws.
 */

import { unwrapTs } from '../ast.ts'
import { isDateMethod } from '../targets/dates.ts'
import type { Known } from '../targets/form.ts'
import { methodOf } from '../targets/methods.ts'
import type { Node, Scope } from './emit.ts'
import { isResponse } from './fetch.ts'
import { knownMatch } from './matching.ts'
import { knownMember } from './members.ts'

const FUNCTIONS: Readonly<Record<string, Known>> = {
  Boolean: 'boolean',
  Number: 'number',
  String: 'text',
  encodeURIComponent: 'text',
  parseFloat: 'number',
  parseInt: 'number',
}
/** Members of `ctx` that are always there. */
const CONTEXT = new Set(['locals', 'params', 'route', 'search', 'url'])

/** What `a ? x : y` is, when it is `a` or `b`. */
const either = (a: Known | undefined, b: Known | undefined): Known | undefined => {
  if (a === undefined || b === undefined) return undefined
  return a === b ? a : 'some'
}

/** What a call gives. */
function called(e: Node, scope: Scope): Known | undefined {
  const callee = unwrapTs(e.callee)
  if (callee.type === 'Identifier')
    return !scope.get(callee.name) && Object.hasOwn(FUNCTIONS, callee.name)
      ? FUNCTIONS[callee.name]
      : undefined
  if (callee.type !== 'MemberExpression' || callee.computed) return undefined
  const name: string = callee.property.name
  const of = unwrapTs(callee.object)
  if (of.type === 'Identifier' && scope.get(of.name)?.kind === 'collection')
    return name === 'has' || name === 'delete' ? 'boolean' : undefined
  if (of.type === 'Identifier' && !scope.get(of.name)) {
    if (of.name === 'Object') return /^(keys|values|entries)$/.test(name) ? 'list' : undefined
    if (of.name === 'Math' || of.name === 'Date') return 'number'
    return undefined
  }
  const isDate = isNewDate(of) || (of.type === 'Identifier' && scope.get(of.name)?.kind === 'date')
  if (isDate && isDateMethod(name)) return name === 'toISOString' ? 'text' : 'number'
  const match = knownMatch(e, scope)
  if (match) return match
  const method = methodOf(name)
  if (method?.gives !== 'same') return method?.gives
  // `slice` and `concat` give what they are called on, a string or an array: there in any case.
  return knownOf(of, scope) ?? 'some'
}

/** What is known of the value of `node`. */
export function knownOf(node: Node, scope: Scope): Known | undefined {
  const e = unwrapTs(node)
  switch (e.type) {
    case 'Literal':
      if (typeof e.value === 'string') return 'text'
      if (typeof e.value === 'number') return 'number'
      return typeof e.value === 'boolean' ? 'boolean' : undefined
    case 'TemplateLiteral':
      return 'text'
    case 'ArrayExpression':
      return 'list'
    case 'ObjectExpression':
      return 'object'
    case 'JSXElement':
    case 'JSXFragment':
      return 'some'
    case 'Identifier': {
      const b = scope.get(e.name)
      if (b?.kind !== 'value') return undefined
      // A `let` that held a response may hold `null` by now.
      return b.known ?? ((b.response && !b.mutable) || b.shape?.there ? 'some' : undefined)
    }
    case 'AwaitExpression':
      return isResponse(e, scope) ? 'some' : undefined
    case 'UnaryExpression':
      if (e.operator === 'typeof') return 'text'
      if (e.operator === '!') return 'boolean'
      return e.operator === 'void' ? undefined : 'number'
    case 'BinaryExpression': {
      if (e.operator === '+') {
        const sides = [knownOf(e.left, scope), knownOf(e.right, scope)]
        if (sides.includes('text')) return 'text'
        return sides.every((s) => s === 'number' || s === 'boolean') ? 'number' : 'some'
      }
      return /^([-*/%]|\*\*)$/.test(e.operator) ? 'number' : 'boolean'
    }
    case 'ConditionalExpression':
      return either(knownOf(e.consequent, scope), knownOf(e.alternate, scope))
    case 'LogicalExpression': {
      const right = knownOf(e.right, scope)
      // `a && b` is `a` when that is `null`; `a ?? b` and `a || b` never are, unless `b` is.
      if (e.operator === '&&') return either(knownOf(e.left, scope), right)
      return right === undefined ? undefined : either(knownOf(e.left, scope) ?? 'some', right)
    }
    case 'CallExpression':
      return called(e, scope)
    case 'MemberExpression': {
      if (e.computed) return undefined
      const of = unwrapTs(e.object)
      const b = of.type === 'Identifier' ? scope.get(of.name) : undefined
      if (b?.kind === 'collection') return e.property.name === 'size' ? 'number' : undefined
      if (b?.kind === 'ctx' && CONTEXT.has(e.property.name)) return 'object'
      const kind = e.property.name === 'length' ? knownOf(of, scope) : undefined
      return kind === 'text' || kind === 'list' ? 'number' : knownMember(e, scope)
    }
    default:
      return undefined
  }
}

/** Whether a value is known to be a text, a number or `true`: nobody who gets it can change it. */
export const isFixed = (node: Node, scope: Scope): boolean =>
  /^(text|number|boolean)$/.test(knownOf(node, scope) ?? '')

/** `new Date(…)`, a date that nobody else has. */
export function isNewDate(node: Node): boolean {
  const e = unwrapTs(node)
  const callee = e.type === 'NewExpression' ? unwrapTs(e.callee) : undefined
  return callee?.type === 'Identifier' && callee.name === 'Date'
}

/** Whether an array is made where it is written, so that nothing else holds it. */
export function isFresh(node: Node, scope: Scope): boolean {
  const e = unwrapTs(node)
  if (e.type === 'ArrayExpression') return true
  if (e.type !== 'CallExpression') return false
  const callee = unwrapTs(e.callee)
  if (callee.type !== 'MemberExpression' || callee.computed) return false
  if (called(e, scope) === 'list') return true
  const gives = methodOf(callee.property.name)?.gives
  return gives === 'list' || gives === 'same'
}

/** Whether evaluating `node` does nothing and cannot throw: it may run before or after a check. */
export function isPlain(node: Node, scope: Scope): boolean {
  const e = unwrapTs(node)
  const all = (nodes: (Node | null)[]): boolean => nodes.every((n) => !!n && isPlain(n, scope))
  switch (e.type) {
    case 'Literal':
      return true
    case 'Identifier': {
      const b = scope.get(e.name)
      return (
        b === undefined || (b.kind === 'value' && (b.at.is === 'variable' || b.at.is === 'number'))
      )
    }
    case 'TemplateLiteral':
      return all(e.expressions)
    case 'UnaryExpression':
      return isPlain(e.argument, scope)
    case 'BinaryExpression':
    case 'LogicalExpression':
      return all([e.left, e.right])
    case 'ConditionalExpression':
      return all([e.test, e.consequent, e.alternate])
    case 'ArrayExpression':
      return all(e.elements)
    default:
      return false
  }
}

/** Whether evaluating `node` twice gives the same, for a target whose objects have no getters: `row.kind`. */
export function isSteady(node: Node, scope: Scope): boolean {
  const e = unwrapTs(node)
  if (e.type === 'MemberExpression') return !e.computed && isSteady(e.object, scope)
  if (e.type === 'TemplateLiteral') return e.expressions.every((n: Node) => isSteady(n, scope))
  if (e.type === 'BinaryExpression') return isSteady(e.left, scope) && isSteady(e.right, scope)
  return isPlain(e, scope)
}
