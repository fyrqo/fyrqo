/** The comparison that a `sort` is called with, as the numbers it orders by. */
import { type AnyNode, asNode, asNodes, unwrapTs } from '../ast.ts'
import { FUNCTIONS } from './answers.ts'

/** One number to order by, `a.price` in `a.price - b.price`. */
export interface SortKey {
  /** The parameter that it is read from. */
  readonly param: AnyNode
  readonly of: AnyNode
  /** From high to low: the second parameter stands first. */
  readonly descending: boolean
}

/** Places in the source, which are no part of what the code means. */
const PLACES = new Set(['start', 'end', 'loc', 'range', 'parent'])

/** Whether `b` is `a` with the variable `to` wherever `a` has `from`. A function inside could hide the names. */
function mirrors(a: unknown, b: unknown, from: string, to: string, isName = true): boolean {
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, i) => mirrors(item, b[i], from, to))
    )
  const [x, y] = [asNode(a), asNode(b)]
  if (!x || !y) return typeof a !== 'object' ? Object.is(a, b) : a === null && b === null
  if (x.type !== y.type || FUNCTIONS.has(x.type)) return false
  if (isName && x.type === 'Identifier') {
    // A side reads one of the two alone: with both it may give an order that is none.
    if (x.name === to || y.name === from) return false
    return y.name === (x.name === from ? to : x.name)
  }
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((key) => {
    if (PLACES.has(key)) return true
    // Not the name of a field.
    const named = !(key === 'property' || key === 'key') || x.computed === true
    return mirrors(x[key], y[key], from, to, named)
  })
}

/** What a function gives that does nothing else. */
function given(fn: AnyNode): AnyNode | undefined {
  const body = asNode(fn.body)
  if (body?.type !== 'BlockStatement' && body?.type !== 'FunctionBody') return body
  const [only, more] = asNodes(body.body)
  return only?.type === 'ReturnStatement' && !more ? asNode(only.argument) : undefined
}

/**
 * The numbers that `(a, b) => a.price - b.price || a.id - b.id` orders by, the first of them first. `undefined` for any
 * other comparison: JavaScript leaves the result of one that is no order, such as `a > b ? 1 : -1`, to the engine.
 */
export function sortKeys(fn: AnyNode): readonly SortKey[] | undefined {
  const [a, b, more] = asNodes(fn.params)
  const body = given(fn)
  if (a?.type !== 'Identifier' || b?.type !== 'Identifier' || more || !body) return undefined
  const [first, second] = [String(a.name), String(b.name)]
  const keys: SortKey[] = []
  const read = (node: AnyNode): boolean => {
    const e = unwrapTs(node)
    const [left, right] = [asNode(e.left), asNode(e.right)]
    if (!left || !right) return false
    if (e.type === 'LogicalExpression' && e.operator === '||') return read(left) && read(right)
    if (e.type !== 'BinaryExpression' || e.operator !== '-') return false
    // The same on both sides is no number of an item, and `0` for all of them.
    if (mirrors(left, right, '', '')) return false
    const descending = mirrors(left, right, second, first)
    if (!descending && !mirrors(left, right, first, second)) return false
    keys.push({ param: descending ? b : a, of: left, descending })
    return true
  }
  return read(body) ? keys : undefined
}
