/**
 * Other ways to write what has a form already. `rows.toSorted(byDate)` is `[...rows].sort(byDate)`, and a `reduce()` that
 * fills an object is a loop over it. The syntax of a file is changed here once, before anything reads it, so that what
 * holds for the one way holds for the other. Each part keeps its place in the file, by which its type is known.
 */

import { type AnyNode, asNode, asNodes, isNode, unwrapTs } from '../ast.ts'
import { nameOf } from '../routes.ts'
import { LOOPS, literal, namesIn } from '../rust/nodes.ts'
import { regrouped } from './regroup.ts'

interface Made {
  readonly type: string
  readonly [part: string]: unknown
}

/** A node where `at` is. */
const made = (at: AnyNode, node: Made): AnyNode => ({ ...node, start: at.start, end: at.end })

const named = (at: AnyNode, name: string): AnyNode => made(at, { type: 'Identifier', name })

const member = (at: AnyNode, object: AnyNode, name: string): AnyNode =>
  made(at, {
    type: 'MemberExpression',
    object,
    property: named(at, name),
    computed: false,
    optional: false,
  })

const called = (at: AnyNode, callee: AnyNode, args: readonly AnyNode[] = []): AnyNode =>
  made(at, { type: 'CallExpression', callee, arguments: args, optional: false })

/** `object.name(…)` without a `?.` before it, which would leave out what stands behind it as well. */
function methodCall(node: unknown): { name: string; on: AnyNode; args: AnyNode[] } | undefined {
  const call = asNode(node)
  const callee = asNode(call?.callee)
  const on = asNode(callee?.object)
  if (call?.type !== 'CallExpression' || callee?.type !== 'MemberExpression' || !on)
    return undefined
  const name = nameOf(callee.property)
  if (callee.computed || name === undefined || mayStop(call)) return undefined
  return { name, on, args: asNodes(call.arguments) }
}

function mayStop(link: AnyNode | undefined): boolean {
  if (!link || !/^(Call|Member|Chain|TSNonNull)Expression$/.test(link.type)) return false
  return link.optional === true || mayStop(asNode(link.callee ?? link.object ?? link.expression))
}

/** `rows.toSorted(compare)` */
function sortedCopy(node: AnyNode): AnyNode | undefined {
  const call = methodCall(node)
  if (call?.name !== 'toSorted') return undefined
  const spread = made(call.on, { type: 'SpreadElement', argument: call.on })
  const copy = made(call.on, { type: 'ArrayExpression', elements: [spread] })
  return called(node, member(node, copy, 'sort'), call.args)
}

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

/** The place of a name that is not in the file: its type is that of its value. */
const NOWHERE = { start: -1, end: -1 }

/** `[a, b] = [b, a]`: what is there now has names, and then each place gets its new value. */
function swapped(node: AnyNode): AnyNode | undefined {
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

/** `{ ...(has && { a: 1 }) }`: nothing is spread of `false`, `0`, `''` and what is missing. */
function spreadWhen(node: AnyNode): void {
  if (node.type !== 'ObjectExpression') return
  for (const part of asNodes(node.properties)) {
    const given = part.type === 'SpreadElement' ? asNode(part.argument) : undefined
    const all = given && unwrapTs(given)
    const consequent = asNode(all?.right)
    if (all?.type !== 'LogicalExpression' || all.operator !== '&&' || !consequent) continue
    if (unwrapTs(consequent).type !== 'ObjectExpression') continue
    const alternate = made(all, { type: 'ObjectExpression', properties: [] })
    part.argument = made(all, {
      type: 'ConditionalExpression',
      test: all.left,
      consequent,
      alternate,
    })
  }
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

/**
 * `rows.reduce((all, row) => { all[row.kind] = row; return all }, {})`: a function that makes the object, fills it in a
 * loop and gives it.
 */
function filledBy(node: AnyNode): AnyNode | undefined {
  const call = methodCall(node)
  const [callback, start, more] = call?.args ?? []
  if (call?.name !== 'reduce' || !callback || !start || more) return undefined
  const f = unwrapTs(callback)
  const body = asNode(f.body)
  const [all, item, index, last] = asNodes(f.params)
  if (!/^(Arrow)?FunctionExpression$/.test(f.type) || f.async || f.generator) return undefined
  if (!/^(BlockStatement|FunctionBody)$/.test(body?.type ?? '') || !body) return undefined
  if (all?.type !== 'Identifier' || !item || item.type === 'AssignmentPattern' || last)
    return undefined
  if (!/^(Array|Object|New)Expression$/.test(unwrapTs(start).type)) return undefined
  const statements = asNodes(body.body)
  const end = statements.at(-1)
  const returns = returnsIn(statements)
  const name = nameOf(all)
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

/** `for (const key in sums)` */
function keysOver(node: AnyNode): void {
  const over = asNode(node.right)
  if (node.type !== 'ForInStatement' || !over) return
  node.type = 'ForOfStatement'
  node.right = called(over, member(over, named(over, 'Object'), 'keys'), [over])
}

/** `const next = queue.shift()` as two statements: it takes the item, and then it is gone. */
function takenOut(statement: AnyNode): AnyNode[] {
  const [declarator, more] = asNodes(statement.declarations)
  const init = asNode(declarator?.init)
  if (statement.type !== 'VariableDeclaration' || !declarator || !init || more) return [statement]
  const call = unwrapTs(init)
  const { name, on, args } = methodCall(call) ?? {}
  if ((name !== 'pop' && name !== 'shift') || on?.type !== 'Identifier' || args?.length)
    return [statement]
  const place = made(call, { type: 'Literal', value: name === 'shift' ? 0 : -1 })
  const reads = called(call, member(call, on, 'at'), [place])
  const behind = { start: statement.end, end: statement.end }
  const taking = { ...called(call, member(call, { ...on }, name)), ...behind }
  const takes = { type: 'ExpressionStatement', expression: taking, ...behind }
  Object.assign(call, reads)
  return [statement, takes]
}

/** Whether a `return`, `break` or `continue` in `body` leads out of it. */
function leavesIt(body: unknown, inside = { stops: false, goesOn: false }): boolean {
  if (Array.isArray(body)) return body.some((one) => leavesIt(one, inside))
  if (!isNode(body) || /Function/.test(body.type)) return false
  if (body.type === 'ReturnStatement') return true
  if (body.type === 'BreakStatement') return !inside.stops || body.label != null
  if (body.type === 'ContinueStatement') return !inside.goesOn || body.label != null
  const isLoop = LOOPS.has(body.type)
  const stops = inside.stops || isLoop || body.type === 'SwitchStatement'
  const within = { stops, goesOn: inside.goesOn || isLoop }
  return Object.entries(body).some(([key, part]) => key !== 'parent' && leavesIt(part, within))
}

/** What no app calls a variable. */
const THROWN = '__thrown'

/**
 * `try { … } finally { … }` that is not left on the way: what `finally` does stands behind it, and where an error goes
 * on, before that.
 */
function closing(node: AnyNode): AnyNode | undefined {
  const [block, last] = [asNode(node.block), asNode(node.finalizer)]
  if (node.type !== 'TryStatement' || !block || !last) return undefined
  if ([block, node.handler, last].some((part) => leavesIt(part))) return undefined
  const tried = node.handler
    ? made(node, { type: 'BlockStatement', body: [made(node, { ...node, finalizer: null })] })
    : block
  const again = made(last, { type: 'ThrowStatement', argument: named(last, THROWN) })
  const caught = made(last, { type: 'BlockStatement', body: [last, again] })
  const handler = made(last, { type: 'CatchClause', param: named(last, THROWN), body: caught })
  const all = made(node, { type: 'TryStatement', block: tried, handler, finalizer: null })
  return made(node, { type: 'BlockStatement', body: [all, structuredClone(last)] })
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

/** Whether nothing behind the statement runs. */
function isLast(statement: AnyNode | undefined): boolean {
  if (!statement) return false
  if (/^(Break|Continue|Return|Throw)Statement$/.test(statement.type)) return true
  if (statement.type === 'BlockStatement') return isLast(asNodes(statement.body).at(-1))
  return (
    statement.type === 'IfStatement' &&
    isLast(asNode(statement.consequent)) &&
    isLast(asNode(statement.alternate))
  )
}

/** A `case` that goes on with the next one has the statements of that one as well. */
function goingOn(node: AnyNode): void {
  if (node.type !== 'SwitchStatement') return
  const cases = asNodes(node.cases)
  for (const [i, one] of [...cases.entries()].reverse()) {
    const [own, next] = [asNodes(one.consequent), asNodes(cases[i + 1]?.consequent)]
    const goesOn = own.length > 0 && next.length > 0 && !isLast(own.at(-1))
    // The names of the one would be there twice.
    if (!goesOn || [...own, ...next].some(({ type }) => type.endsWith('Declaration'))) continue
    const all = [...own, ...structuredClone(next)]
    one.consequent = isLast(all.at(-1))
      ? all
      : [...all, made(one, { type: 'BreakStatement', label: null })]
  }
}

const WAYS = [sortedCopy, fromTheEnd, assigned, swapped, filled, filledBy, counted, closing]

/** Changes the syntax `tree` of a file. */
export function respell(tree: unknown): void {
  if (Array.isArray(tree)) {
    for (const one of tree) respell(one)
    if (tree.some((one) => isNode(one) && one.type === 'VariableDeclaration') && tree.every(isNode))
      tree.splice(0, tree.length, ...regrouped(tree.flatMap(takenOut)))
    return
  }
  if (!isNode(tree)) return
  for (const [key, part] of Object.entries(tree)) if (key !== 'parent') respell(part)
  spreadWhen(tree)
  keysOver(tree)
  goingOn(tree)
  for (const way of WAYS) {
    const other = way(tree)
    if (!other) continue
    for (const key of Object.keys(tree)) Reflect.deleteProperty(tree, key)
    Object.assign(tree, other)
    return
  }
}
