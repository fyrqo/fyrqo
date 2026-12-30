/**
 * Other ways to write what has a form already. `rows.toSorted(byDate)` is `[...rows].sort(byDate)`, and a `reduce()` that
 * fills an object is a loop over it. The syntax of a file is changed here once, before anything reads it, so that what
 * holds for the one way holds for the other. Each part keeps its place in the file, by which its type is known.
 */

import { type AnyNode, asNode, asNodes, isNode, unwrapTs } from '../ast.ts'
import { LOOPS } from '../rust/nodes.ts'
import { decidedInPlace } from '../targets/decided.ts'
import { sortedInPlace } from '../targets/directions.ts'
import { entered } from '../targets/entering.ts'
import { gathered } from '../targets/gathered.ts'
import { called, made, member, methodCall, named } from '../targets/made.ts'
import { regrouped } from '../targets/regroup.ts'
import { EXPRESSIONS, keysOver, swapped, takenOut } from '../targets/ways.ts'
import { hashed } from './held-hash.ts'
import { withoutMarks } from './plain-letters.ts'

/** `rows.toSorted(compare)` */
function sortedCopy(node: AnyNode): AnyNode | undefined {
  const call = methodCall(node)
  if (call?.name !== 'toSorted') return undefined
  const spread = made(call.on, { type: 'SpreadElement', argument: call.on })
  const copy = made(call.on, { type: 'ArrayExpression', elements: [spread] })
  return called(node, member(node, copy, 'sort'), call.args)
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

const WAYS = [...EXPRESSIONS, withoutMarks, sortedCopy, swapped, sortedInPlace, closing]

/** Changes the syntax `tree` of a file. */
export function respell(tree: unknown): void {
  decidedInPlace(tree)
  entered(tree, 'duoryn')
  rewrite(tree)
}

function rewrite(tree: unknown): void {
  if (Array.isArray(tree)) {
    const isBlock =
      tree.some((one) => isNode(one) && one.type === 'VariableDeclaration') && tree.every(isNode)
    // Before a `reduce()` is another expression.
    if (isBlock) tree.splice(0, tree.length, ...tree.flatMap((one) => gathered(one) ?? [one]))
    for (const one of tree) rewrite(one)
    if (isBlock) tree.splice(0, tree.length, ...regrouped(hashed(tree.flatMap(takenOut))))
    return
  }
  if (!isNode(tree)) return
  for (const [key, part] of Object.entries(tree)) if (key !== 'parent') rewrite(part)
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
