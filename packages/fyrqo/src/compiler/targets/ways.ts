/**
 * Other ways to write what has a form already, for every target: `rows.findLast(isOpen)` is a search of the list turned
 * round, and a `reduce()` that fills an object is a loop over it. Each part keeps its place in the file.
 */

import { type AnyNode, asNode, asNodes, isNode, unwrapTs } from '../ast.ts'
import { nameOf, scopeNames } from '../routes.ts'
import { LOOPS, literal, namesIn } from '../rust/nodes.ts'
import { inEitherWay } from './directions.ts'
import { enteringSteps } from './entering.ts'
import { called, made, member, methodCall, NOWHERE, named } from './made.ts'

/** `[...list]`, turned round. */
function turned(at: AnyNode, list: AnyNode): AnyNode {
  const spread = made(list, { type: 'SpreadElement', argument: list })
  const copy = made(list, { type: 'ArrayExpression', elements: [spread] })
  return called(at, member(at, copy, 'reverse'))
}

/** `rows.findLast(isOpen)` and `rows.reduceRight(add, 0)`, whose function does not ask where in the list it is. */
function fromTheEnd(node: AnyNode): AnyNode | undefined {
  const call = methodCall(node)
  const [callback, start, more] = call?.args ?? []
  const finds = call?.name === 'findLast'
  if (!call || !callback || more || (finds ? start : call.name !== 'reduceRight' || !start))
    return undefined
  const f = unwrapTs(callback)
  const params = asNodes(f.params)
  if (!/^(Arrow)?FunctionExpression$/.test(f.type) || params.length > (finds ? 1 : 2))
    return undefined
  if (params.some(({ type }) => type === 'RestElement')) return undefined
  return called(node, member(node, turned(node, call.on), finds ? 'find' : 'reduce'), call.args)
}

/** `Object.assign({}, a, b)`: a new object of what they have. */
function assigned(node: AnyNode): AnyNode | undefined {
  const call = methodCall(node)
  const [first, ...others] = call?.args ?? []
  if (call?.name !== 'assign' || nameOf(call.on) !== 'Object' || !first || !others.length)
    return undefined
  if (call.on.type !== 'Identifier' || unwrapTs(first).type !== 'ObjectExpression') return undefined
  if (others.some(({ type }) => type === 'SpreadElement')) return undefined
  const spread = others.map((one) => made(one, { type: 'SpreadElement', argument: one }))
  const properties = [...asNodes(unwrapTs(first).properties), ...spread]
  return made(node, { type: 'ObjectExpression', properties })
}

/** `{ length: size }` */
function lengthOf(size: AnyNode): AnyNode {
  const key = named(size, 'length')
  const property = made(size, { type: 'Property', kind: 'init', key, value: size, computed: false })
  return made(size, { type: 'ObjectExpression', properties: [property] })
}

/** `new Array(3).fill('')`: each place has a value of its own here, so it is one that nobody tells from another. */
function filled(node: AnyNode): AnyNode | undefined {
  const call = methodCall(node)
  const [value, more] = call?.args ?? []
  if (call?.name !== 'fill' || !value || more || !literal(value)) return undefined
  const list = unwrapTs(call.on)
  const [size, second] = asNodes(list.arguments)
  if (!/^(New|Call)Expression$/.test(list.type) || nameOf(list.callee) !== 'Array') return undefined
  // A size that is no length of a list is an error of JavaScript.
  if (!size || second || typeof literal(size)?.value !== 'number') return undefined
  const gives = made(value, { type: 'ArrowFunctionExpression', params: [], body: value })
  return called(node, member(node, named(list, 'Array'), 'from'), [lengthOf(size), gives])
}

/** `[...Array(3).keys()]`: the numbers from 0 on. */
function counted(node: AnyNode): AnyNode | undefined {
  const call = methodCall(node)
  const list = call?.name === 'keys' && call.args.length === 0 ? unwrapTs(call.on) : undefined
  const [size, more] = asNodes(list?.arguments)
  if (!list || !/^(New|Call)Expression$/.test(list.type) || nameOf(list.callee) !== 'Array')
    return undefined
  if (!size || more || typeof literal(size)?.value !== 'number') return undefined
  const params = [named(size, '__none'), named(size, '__at')]
  const body = named(size, '__at')
  const gives = made(size, { type: 'ArrowFunctionExpression', params, body, expression: true })
  return called(node, member(node, named(list, 'Array'), 'from'), [lengthOf(size), gives])
}

/** The `return`s of a function, and whether each could be the `continue` of a loop around its body. */
function returnsIn(body: unknown, inLoop = false): { at: AnyNode; inLoop: boolean }[] {
  if (Array.isArray(body)) return body.flatMap((one) => returnsIn(one, inLoop))
  if (!isNode(body) || /Function/.test(body.type)) return []
  if (body.type === 'ReturnStatement') return [{ at: body, inLoop }]
  const inside = inLoop || LOOPS.has(body.type) || body.type === 'ForInStatement'
  return Object.entries(body).flatMap(([key, part]) =>
    key === 'parent' ? [] : returnsIn(part, inside),
  )
}

/** Whether a block in `code`, which is no function of its own, has another variable `name`. */
function hidesIn(code: unknown, name: string | undefined): boolean {
  if (Array.isArray(code)) return code.some((one) => hidesIn(one, name))
  if (!isNode(code) || /Function/.test(code.type)) return false
  return (
    (!!name && scopeNames(code).includes(name)) ||
    Object.entries(code).some(([key, part]) => key !== 'parent' && hidesIn(part, name))
  )
}

/**
 * The statements of `(all, row) => all.set(row.id, row)` and of a body that returns `all.set(…)`, with that as a step
 * before `return all`.
 */
function givingAll(body: AnyNode, all: AnyNode): AnyNode[] {
  const isAll = (on: AnyNode): boolean => on.type === 'Identifier' && nameOf(on) === nameOf(all)
  const back = (at: AnyNode): AnyNode =>
    made(at, { type: 'ReturnStatement', argument: named(at, nameOf(all) ?? '') })
  const stepsOf = (value: AnyNode | undefined): AnyNode[] | undefined => {
    const steps = value && enteringSteps(value, isAll)
    return steps && [...steps, back(steps.at(-1) ?? body)]
  }
  const within = (code: unknown): void => {
    if (Array.isArray(code)) for (const one of code) within(one)
    if (!isNode(code) || /Function/.test(code.type)) return
    const steps = code.type === 'ReturnStatement' ? stepsOf(asNode(code.argument)) : undefined
    if (steps) {
      for (const key of Object.keys(code)) Reflect.deleteProperty(code, key)
      Object.assign(code, made(steps[0] ?? body, { type: 'BlockStatement', body: steps }))
      return
    }
    for (const [key, part] of Object.entries(code)) if (key !== 'parent') within(part)
  }
  if (!/^(BlockStatement|FunctionBody)$/.test(body.type)) return stepsOf(body) ?? []
  const statements = asNodes(body.body)
  const last = statements.at(-1)
  const end = last?.type === 'ReturnStatement' ? stepsOf(asNode(last.argument)) : undefined
  const own = end ? [...statements.slice(0, -1), ...end] : statements
  within(own)
  return own
}

/**
 * `rows.reduce((all, row) => { all[row.kind] = row; return all }, {})`: a function that makes the object, fills it in a
 * loop and gives it.
 */
export function filledBy(node: AnyNode): AnyNode | undefined {
  const call = methodCall(node)
  const [callback, start, more] = call?.args ?? []
  if (call?.name !== 'reduce' || !callback || !start || more) return undefined
  const f = unwrapTs(callback)
  const body = asNode(f.body)
  const [all, item, index, last] = asNodes(f.params)
  if (!/^(Arrow)?FunctionExpression$/.test(f.type) || f.async || f.generator) return undefined
  if (!body) return undefined
  if (all?.type !== 'Identifier' || !item || item.type === 'AssignmentPattern' || last)
    return undefined
  if (!/^(Array|Object|New)Expression$/.test(unwrapTs(start).type)) return undefined
  const name = nameOf(all)
  // Only `set()` and `add()` of these two give what they are called on.
  const isKeyed = /^(Map|Set)$/.test(nameOf(unwrapTs(start).callee) ?? '')
  const isBlock = /^(BlockStatement|FunctionBody)$/.test(body.type)
  if (!isBlock && !isKeyed) return undefined
  if (isBlock && hidesIn(body.body, name)) return undefined
  const statements = isKeyed ? givingAll(body, all) : asNodes(body.body)
  const end = statements.at(-1)
  const returns = returnsIn(statements)
  const isAll = ({ at, inLoop }: { at: AnyNode; inLoop: boolean }): boolean => {
    const value = asNode(at.argument)
    return !inLoop && !!value && value.type === 'Identifier' && nameOf(value) === name
  }
  if (end?.type !== 'ReturnStatement' || !returns.every(isAll)) return undefined
  // What the list is called around it may be another thing among the parameters.
  const inside = new Set([all, item, ...(index ? [index] : [])].flatMap((one) => [...namesIn(one)]))
  if ([call.on, start].some((one) => [...namesIn(one)].some((used) => inside.has(used))))
    return undefined
  for (const { at } of returns)
    if (at !== end) Object.assign(at, { type: 'ContinueStatement', argument: null, label: null })
  const declared = (kind: string, id: AnyNode, init: AnyNode | null): AnyNode => {
    const declarator = made(id, { type: 'VariableDeclarator', id, init })
    return made(id, { type: 'VariableDeclaration', kind, declarations: [declarator] })
  }
  const both = index && made(index, { type: 'ArrayPattern', elements: [index, item] })
  const loop = made(body, {
    type: 'ForOfStatement',
    left: declared('const', both ?? item, null),
    right: both ? called(call.on, member(call.on, call.on, 'entries')) : call.on,
    body: made(body, { type: 'BlockStatement', body: statements.slice(0, -1) }),
  })
  const steps = [declared('let', all, start), loop, end]
  const all1 = made(body, { type: 'BlockStatement', body: steps })
  return called(node, made(node, { type: 'ArrowFunctionExpression', params: [], body: all1 }))
}

/** Each gives another way to write an expression, and leaves the node itself as it is, but for the last. */
export const EXPRESSIONS = [inEitherWay, fromTheEnd, assigned, filled, counted, filledBy]

/** Another way to write the expression `node`, which stays as it is. */
export function otherWay(node: AnyNode): AnyNode | undefined {
  if (node.type !== 'CallExpression') return undefined
  const isReduce = methodCall(node)?.name === 'reduce'
  const from = isReduce ? structuredClone(node) : node
  for (const way of EXPRESSIONS) {
    const other = way(from)
    if (other) return other
  }
  return undefined
}

/** `[a, b] = [b, a]`: what is there now has names, and then each place gets its new value. */
export function swapped(node: AnyNode): AnyNode | undefined {
  const to = asNode(node.expression)
  if (node.type !== 'ExpressionStatement' || to?.type !== 'AssignmentExpression') return undefined
  const [left, right] = [asNode(to.left), asNode(to.right)]
  if (to.operator !== '=' || left?.type !== 'ArrayPattern' || !right) return undefined
  const list = unwrapTs(right)
  if (list.type !== 'ArrayExpression') return undefined
  const [targets, values] = [asNodes(left.elements), asNodes(list.elements)]
  const isWhole = (all: unknown, some: readonly AnyNode[]): boolean =>
    Array.isArray(all) && all.length === some.length
  if (!isWhole(left.elements, targets) || !isWhole(list.elements, values)) return undefined
  if (targets.length !== values.length) return undefined
  if (!targets.every(({ type }) => /^(Identifier|MemberExpression)$/.test(type))) return undefined
  if (values.some(({ type }) => type === 'SpreadElement')) return undefined
  const names = values.map((_, i) => ({ type: 'Identifier', name: `__now${i}`, ...NOWHERE }))
  const id = made(left, { type: 'ArrayPattern', elements: names })
  const declarator = made(node, { type: 'VariableDeclarator', id, init: right })
  const held = made(node, {
    type: 'VariableDeclaration',
    kind: 'const',
    declarations: [declarator],
  })
  const set = targets.map((target, i) => {
    const expression = made(target, {
      type: 'AssignmentExpression',
      operator: '=',
      left: target,
      right: named(values[i] ?? target, `__now${i}`),
    })
    return made(target, { type: 'ExpressionStatement', expression })
  })
  return made(node, { type: 'BlockStatement', body: [held, ...set] })
}

/** `for (const key in sums)` */
export function keysOver(node: AnyNode): void {
  const over = asNode(node.right)
  if (node.type !== 'ForInStatement' || !over) return
  node.type = 'ForOfStatement'
  node.right = called(over, member(over, named(over, 'Object'), 'keys'), [over])
}

/** What `queue.shift()`, `list.push(item)` and `list.splice(at, 1)` give, read before or behind the change. */
function given(call: AnyNode, name: string, on: AnyNode, args: readonly AnyNode[]) {
  const number = (value: number): AnyNode => made(call, { type: 'Literal', value })
  const sliced = (list: AnyNode, ...from: AnyNode[]): AnyNode =>
    called(call, member(call, list, 'slice'), from)
  const [at, count, more] = args
  switch (name) {
    case 'pop':
    case 'shift':
      if (at) return undefined
      return { value: called(call, member(call, on, 'at'), [number(name === 'shift' ? 0 : -1)]) }
    case 'push':
    case 'unshift':
      return { value: member(call, on, 'length'), isBehind: true }
    case 'splice': {
      const place = at && unwrapTs(at)
      const isMinus = place?.type === 'UnaryExpression' && place.operator === '-'
      const start = place && literal((isMinus && asNode(place.argument)) || place)?.value
      const size = count && literal(count)?.value
      // The place is worked out twice, and a size below 0 takes nothing.
      if (!at || more || (typeof start !== 'number' && place?.type !== 'Identifier'))
        return undefined
      const rest = sliced(on, structuredClone(at))
      if (!count) return { value: rest }
      return typeof size === 'number' && size >= 0
        ? { value: sliced(rest, number(0), structuredClone(count)) }
        : undefined
    }
  }
  return undefined
}

/** `const next = queue.shift()` as two statements: it takes the item, and then it is gone. */
export function takenOut(statement: AnyNode): AnyNode[] {
  const [declarator, more] = asNodes(statement.declarations)
  const init = asNode(declarator?.init)
  if (statement.type !== 'VariableDeclaration' || !declarator || !init || more) return [statement]
  const call = unwrapTs(init)
  const { name, on, args } = methodCall(call) ?? {}
  if (!name || on?.type !== 'Identifier' || !args) return [statement]
  const gives = given(call, name, on, args)
  if (!gives) return [statement]
  const there = gives.isBehind ? statement.start : statement.end
  const behind = { start: there, end: there }
  const taking = { ...called(call, member(call, { ...on }, name), args), ...behind }
  const takes = { type: 'ExpressionStatement', expression: taking, ...behind }
  for (const key of Object.keys(call)) Reflect.deleteProperty(call, key)
  Object.assign(call, gives.value)
  return gives.isBehind ? [takes, statement] : [statement, takes]
}
