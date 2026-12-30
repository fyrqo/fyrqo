/** The comparison that a `sort` is called with, as the numbers it orders by. */
import { type AnyNode, asNode, asNodes, unwrapTs } from '../ast.ts'
import { patternNames } from '../routes.ts'
import type { SortWay } from '../targets/sort-way.ts'
import { FUNCTIONS } from './answers.ts'

/** One number or text to order by, `a.price` in `a.price - b.price`. */
export interface SortKey extends SortWay {
  /** The parameter that it is read from, a name or a pattern. */
  readonly param: AnyNode
  readonly of: AnyNode
}

/** Places in the source and ways to write the same, which are no part of what the code means. */
const PLACES = new Set(['start', 'end', 'loc', 'range', 'parent', 'shorthand'])

type Names = readonly string[]
const NONE: Names = []

/**
 * Whether `b` is `a` with the variables `to` wherever `a` has those of `from`, each for the one in its place. A function
 * inside could hide the names.
 */
function mirrors(a: unknown, b: unknown, from: Names, to: Names, isName = true): boolean {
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
    const [name, other] = [String(x.name), String(y.name)]
    if (to.includes(name) || from.includes(other)) return false
    return other === (to[from.indexOf(name)] ?? name)
  }
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((key) => {
    if (PLACES.has(key)) return true
    // Not the name of a field.
    const named = !(key === 'property' || key === 'key') || x.computed === true
    return mirrors(x[key], y[key], from, to, named)
  })
}

/** What a function gives that does nothing else: `if (test) return 1; return 0` is `test ? 1 : 0`. */
function given(fn: AnyNode): AnyNode | undefined {
  const body = asNode(fn.body)
  if (body?.type !== 'BlockStatement' && body?.type !== 'FunctionBody') return body
  const returned = (of: unknown): AnyNode | undefined => {
    const node = asNode(of)
    const [only, more] = node?.type === 'BlockStatement' ? asNodes(node.body) : [node]
    return only?.type === 'ReturnStatement' && !more ? asNode(only.argument) : undefined
  }
  const statements = asNodes(body.body)
  return statements.slice(0, -1).reduceRight<AnyNode | undefined>(
    (alternate, one) => {
      const consequent = one.type === 'IfStatement' && !one.alternate && returned(one.consequent)
      if (!consequent || !alternate) return undefined
      const { start, end, test } = one
      return { type: 'ConditionalExpression', test, consequent, alternate, start, end }
    },
    returned(statements.at(-1)),
  )
}

/** `1`, `-1` and `0` as numbers. */
function sign(node: AnyNode | undefined): number | undefined {
  const e = node && unwrapTs(node)
  if (e?.type === 'UnaryExpression' && e.operator === '-')
    return -(sign(asNode(e.argument)) ?? Number.NaN)
  return e?.type === 'Literal' && typeof e.value === 'number' ? Math.sign(e.value) : undefined
}

/** `a.name < b.name`: what is compared, and whether it asks for the item `a` to be the smaller one. */
interface Test {
  readonly param: AnyNode
  readonly of: AnyNode
  readonly asks: 'less' | 'more' | 'same' | 'other'
}

const ASKS: ReadonlyMap<unknown, readonly [Test['asks'], Test['asks']]> = new Map([
  ['<', ['less', 'more']],
  ['>', ['more', 'less']],
  ['===', ['same', 'same']],
  ['!==', ['other', 'other']],
])

/**
 * What `(a, b) => a.price - b.price || a.id - b.id` orders by, the first of them first. `a.name < b.name ? -1 : 1` is an
 * order as well, though it never says that two are the same: each engine leaves those as they were, or turns them round
 * where it says that the first of two is the smaller one. `undefined` for any other comparison: JavaScript leaves the
 * result of one that is no order to the engine.
 */
export function sortKeys(fn: AnyNode): readonly SortKey[] | undefined {
  const [a, b, more] = asNodes(fn.params)
  const body = given(fn)
  if (!a || !b || more || !body) return undefined
  const [first, second] = [patternNames(a, []), patternNames(b, [])]
  // `([, a], [, b]) => b - a`: both take the same out of an item.
  if (first.length !== second.length || !mirrors(a, b, first, second)) return undefined
  const keys: SortKey[] = []
  const tested = (node: unknown): Test | undefined => {
    const test = asNode(node)
    const e = test && unwrapTs(test)
    const [left, right] = [asNode(e?.left), asNode(e?.right)]
    const asks = e?.type === 'BinaryExpression' ? ASKS.get(e.operator) : undefined
    if (!asks || !left || !right || mirrors(left, right, NONE, NONE)) return undefined
    if (mirrors(left, right, first, second)) return { param: a, of: left, asks: asks[0] }
    return mirrors(left, right, second, first) ? { param: b, of: left, asks: asks[1] } : undefined
  }
  const isSame = (one: Test, other: Test): boolean =>
    one.param === other.param
      ? mirrors(one.of, other.of, NONE, NONE)
      : mirrors(one.of, other.of, patternNames(one.param, []), patternNames(other.param, []))
  /** `last`: nothing follows it, so it may be one that never says that two are the same. `known`: they differ in this. */
  const choice = (e: AnyNode, last: boolean, known?: Test): boolean => {
    const test = tested(e.test)
    const [then, otherwise] = [asNode(e.consequent), asNode(e.alternate)]
    if (!test || !then || !otherwise || (known && !isSame(test, known))) return false
    if (test.asks === 'same' || test.asks === 'other') {
      const [same, apart] = test.asks === 'same' ? [then, otherwise] : [otherwise, then]
      const inner = unwrapTs(apart)
      if (known || inner.type !== 'ConditionalExpression') return false
      return choice(inner, true, test) && (sign(same) === 0 || read(same, last))
    }
    const { param, of, asks } = test
    const [one, two] = [sign(then), sign(otherwise)]
    if (!one) return false
    const descending = asks === 'less' ? one > 0 : one < 0
    const key = { param, of, descending, compared: true }
    if (two !== undefined) {
      if (two !== -one || !last) return false
      keys.push({ ...key, turned: !known && two < 0 })
      return true
    }
    const next = unwrapTs(otherwise)
    const other = next.type === 'ConditionalExpression' ? tested(next.test) : undefined
    if (!other || known || !isSame(test, other)) return false
    if (other.asks === asks || !/^(less|more)$/.test(other.asks)) return false
    const [ends, rest] = [sign(asNode(next.consequent)), asNode(next.alternate)]
    if (ends !== -one || !rest) return false
    keys.push({ ...key, turned: false })
    return sign(rest) === 0 || read(rest, last)
  }
  const read = (node: AnyNode, last: boolean): boolean => {
    const e = unwrapTs(node)
    if (e.type === 'ConditionalExpression') return choice(e, last)
    const [left, right] = [asNode(e.left), asNode(e.right)]
    if (!left || !right) return false
    if (e.type === 'LogicalExpression' && e.operator === '||')
      return read(left, false) && read(right, last)
    if (e.type !== 'BinaryExpression' || e.operator !== '-') return false
    // The same on both sides is no number of an item, and `0` for all of them.
    if (mirrors(left, right, NONE, NONE)) return false
    const descending = mirrors(left, right, second, first)
    if (!descending && !mirrors(left, right, first, second)) return false
    const param = descending ? b : a
    keys.push({ param, of: left, descending, compared: false, turned: false })
    return true
  }
  return read(body, true) ? keys : undefined
}
