/**
 * A sort whose direction is only known when it runs: `(a, b) => (a.n - b.n) * (down ? -1 : 1)`. Neither target has a
 * comparison that turns round, so it is one sort for each direction, of which one runs.
 */

import { type AnyNode, asNode, asNodes, unwrapTs } from '../ast.ts'
import { patternNames } from '../routes.ts'
import { FUNCTIONS } from '../rust/answers.ts'
import { called, made, member, methodCall } from './made.ts'

/** Which comparison to sort by. `undefined`: by none, so that all stays in its place. */
type Order = AnyNode | undefined
interface Ways {
  readonly test: AnyNode
  readonly yes: Order | Ways
  readonly no: Order | Ways
}

const isWays = (one: Order | Ways): one is Ways =>
  one !== undefined && 'test' in one && !('type' in one)

/** Whether `code` gives the same each time: also `String(name)` and `name.toLowerCase()`. */
export function isSame(code: AnyNode): boolean {
  const e = unwrapTs(code)
  if (isStill(e, new Set())) return true
  const args = asNodes(e.arguments)
  if (e.type !== 'CallExpression' || e.optional === true) return false
  const callee = asNode(e.callee)
  if (callee?.type === 'Identifier')
    return callee.name === 'String' && args.length === 1 && args.every(isSame)
  const call = methodCall(e)
  return (
    !!call && /^(toLowerCase|toUpperCase|trim)$/.test(call.name) && !args.length && isSame(call.on)
  )
}

/** Whether code only looks at what is there, and not at the items that are compared. */
export function isStill(code: AnyNode, names: ReadonlySet<string>): boolean {
  const e = unwrapTs(code)
  const both = [e.left, e.right].map(asNode)
  switch (e.type) {
    case 'Literal':
      return true
    case 'Identifier':
      return !names.has(String(e.name))
    case 'MemberExpression': {
      const on = asNode(e.object)
      return !e.computed && on !== undefined && isStill(on, names)
    }
    case 'UnaryExpression': {
      const of = asNode(e.argument)
      return /^[!-]$/.test(String(e.operator)) && of !== undefined && isStill(of, names)
    }
    case 'BinaryExpression':
    case 'LogicalExpression':
      return both.every((side) => side !== undefined && isStill(side, names))
    default:
      return false
  }
}

const choice = (at: AnyNode, test: AnyNode, consequent: AnyNode, alternate: AnyNode): AnyNode =>
  made(at, { type: 'ConditionalExpression', test, consequent, alternate })

/** A comparison that says the opposite of `code` for each two items. `undefined`: nobody can tell. */
function opposite(code: AnyNode | undefined): AnyNode | undefined {
  const e = code && unwrapTs(code)
  if (!e) return undefined
  const [left, right] = [asNode(e.left), asNode(e.right)]
  if (e.type === 'Literal' && typeof e.value === 'number')
    return made(e, { type: 'UnaryExpression', operator: '-', prefix: true, argument: e })
  if (e.type === 'UnaryExpression' && e.operator === '-') return asNode(e.argument)
  if (e.type === 'BinaryExpression' && e.operator === '-' && left && right)
    return made(e, { type: 'BinaryExpression', operator: '-', left: right, right: left })
  if (e.type === 'LogicalExpression' && e.operator === '||') {
    const [first, second] = [opposite(left), opposite(right)]
    return first && second ? made(e, { ...e, left: first, right: second }) : undefined
  }
  if (e.type !== 'ConditionalExpression') return undefined
  const [then, otherwise] = [opposite(asNode(e.consequent)), opposite(asNode(e.alternate))]
  const test = asNode(e.test)
  return test && then && otherwise ? choice(e, test, then, otherwise) : undefined
}

/** `code * factor` */
function turned(code: AnyNode, factor: AnyNode): Ways | undefined {
  const other = opposite(code)
  if (!other) return undefined
  const by = unwrapTs(factor)
  if (by.type === 'ConditionalExpression') {
    const test = asNode(by.test)
    const sides = [asNode(by.consequent), asNode(by.alternate)].map((side) => side && one(side))
    if (!test || !sides.every((side) => side === 1 || side === -1)) return undefined
    const [yes, no] = sides.map((side) => (side === 1 ? code : other))
    return { test, yes, no }
  }
  // A number that may be anything: `0` and `NaN` say of any two items that they are the same.
  if (!/^(Identifier|MemberExpression)$/.test(by.type)) return undefined
  const is = (operator: string): AnyNode =>
    made(by, {
      type: 'BinaryExpression',
      operator,
      left: by,
      right: made(by, { type: 'Literal', value: 0 }),
    })
  return {
    test: is('<'),
    yes: other,
    no: { test: is('>'), yes: code, no: undefined },
  }
}

/** `1` or `-1` */
function one(node: AnyNode): number | undefined {
  const e = unwrapTs(node)
  const of = e.type === 'UnaryExpression' && e.operator === '-' ? asNode(e.argument) : undefined
  if (of) return -(one(of) ?? Number.NaN)
  return e.type === 'Literal' && typeof e.value === 'number' ? e.value : undefined
}

/** The comparison `code` as one for each direction. */
function waysOf(code: AnyNode, names: ReadonlySet<string>): Ways | undefined {
  const e = unwrapTs(code)
  const [left, right, test] = [asNode(e.left), asNode(e.right), asNode(e.test)]
  if (e.type === 'ConditionalExpression' && test && isStill(test, names)) {
    const [then, otherwise] = [asNode(e.consequent), asNode(e.alternate)]
    return then && otherwise ? { test, yes: then, no: otherwise } : undefined
  }
  if (!left || !right) return undefined
  if (e.type === 'BinaryExpression' && e.operator === '*')
    return isFactor(right, names)
      ? turned(left, right)
      : isFactor(left, names)
        ? turned(right, left)
        : undefined
  if (e.type !== 'LogicalExpression' || e.operator !== '||') return undefined
  const first = waysOf(left, names)
  if (first) return eachWay(first, (own) => (own ? made(e, { ...e, left: own }) : right))
  const second = waysOf(right, names)
  return second && eachWay(second, (own) => (own ? made(e, { ...e, right: own }) : left))
}

function isFactor(code: AnyNode, names: ReadonlySet<string>): boolean {
  const e = unwrapTs(code)
  const test = e.type === 'ConditionalExpression' ? asNode(e.test) : e
  return test !== undefined && isStill(test, names)
}

function eachWay(ways: Ways, change: (order: Order) => Order): Ways {
  const side = (one: Order | Ways): Order | Ways =>
    isWays(one) ? eachWay(one, change) : change(one)
  return { ...ways, yes: side(ways.yes), no: side(ways.no) }
}

/** The sort `node` for each direction, put together by `join`. */
function sorts(
  node: unknown,
  join: (test: AnyNode, then: AnyNode, otherwise: AnyNode) => AnyNode,
): AnyNode | undefined {
  const call = methodCall(node)
  const [callback, more] = call?.args ?? []
  if (!call || !/^(sort|toSorted)$/.test(call.name) || !callback || more) return undefined
  const fn = unwrapTs(callback)
  const code = asNode(fn.body)
  if (!FUNCTIONS.has(fn.type) || !code || code.type === 'BlockStatement') return undefined
  if (asNodes(fn.params).length !== 2) return undefined
  const names = new Set(asNodes(fn.params).flatMap((param) => patternNames(param, [])))
  const ways = waysOf(code, names)
  if (!ways) return undefined
  const spread = made(call.on, { type: 'SpreadElement', argument: call.on })
  const copy = made(call.on, { type: 'ArrayExpression', elements: [spread] })
  const list = call.name === 'sort' ? call.on : copy
  const sorted = (order: Order | Ways): AnyNode => {
    if (isWays(order)) return join(order.test, sorted(order.yes), sorted(order.no))
    if (!order) return list
    const again = waysOf(order, names)
    if (again) return sorted(again)
    return called(call.on, member(call.on, list, 'sort'), [made(fn, { ...fn, body: order })])
  }
  return sorted(ways)
}

/** `rows.toSorted((a, b) => (a.n - b.n) * way)`: another way to write the expression. */
export const inEitherWay = (node: AnyNode): AnyNode | undefined =>
  node.type === 'CallExpression'
    ? sorts(node, (test, then, otherwise) => choice(node, test, then, otherwise))
    : undefined

const isSort = (code: AnyNode | undefined): boolean => methodCall(code)?.name === 'sort'

/** `rows.sort((a, b) => (a.n - b.n) * way)` as a statement, also where the call is written the other way already. */
export function sortedInPlace(node: AnyNode): AnyNode | undefined {
  const call = node.type === 'ExpressionStatement' ? asNode(node.expression) : undefined
  const chosen = call && (inEitherWay(call) ?? call)
  return chosen && chosen.type === 'ConditionalExpression' ? asked(node, chosen) : undefined
}

/** `if` for a choice between sorts. */
function asked(at: AnyNode, { test, consequent, alternate }: AnyNode): AnyNode | undefined {
  const [yes, no] = [asNode(consequent), asNode(alternate)]
  if (!yes || !no || !(isSort(yes) || isSort(no))) return undefined
  const statement = (code: AnyNode): AnyNode => {
    const other = code.type === 'ConditionalExpression' ? asked(at, code) : undefined
    const own = made(code, { type: 'ExpressionStatement', expression: code })
    // The list alone, where all stays in its place.
    const body = other ?? (isSort(code) ? own : undefined)
    return made(code, { type: 'BlockStatement', body: body ? [body] : [] })
  }
  return made(at, {
    type: 'IfStatement',
    test,
    consequent: statement(yes),
    alternate: statement(no),
  })
}
