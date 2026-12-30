/**
 * `const byId = rows.reduce((all, row) => all.set(row.id, row), new Map())`. A `Map` belongs to the function that makes it,
 * so it is made and filled right there, and not in a function that would give it away. What is written behind it may
 * change it as any other.
 */
import { type AnyNode, asNode, asNodes, isNode, unwrapTs } from '../ast.ts'
import { nameOf, scopeNames } from '../routes.ts'
import { called, made, member, methodCall } from './made.ts'
import { filledBy } from './ways.ts'

/** The steps of such a `reduce()`: what makes the `Map`, the loop and `return all`. */
function stepsOf(node: AnyNode): AnyNode[] | undefined {
  const call = methodCall(node)
  const start = call?.name === 'reduce' ? call.args[1] : undefined
  if (!start || !/^(Map|Set)$/.test(nameOf(unwrapTs(start).callee) ?? '')) return undefined
  const filled = filledBy(structuredClone(node))
  return filled && asNodes(asNode(asNode(filled.callee)?.body)?.body)
}

/** Calls the variable `from` in `code` `to`. `false`: one of them is something else somewhere in it. */
function rename(code: unknown, from: string, to: string): boolean {
  if (Array.isArray(code)) return code.every((one) => rename(one, from, to))
  if (!isNode(code)) return true
  if (code.type === 'Identifier') {
    if (nameOf(code) === to) return false
    if (nameOf(code) === from) Object.assign(code, { name: to })
    return true
  }
  if (scopeNames(code).some((name) => name === from || name === to)) return false
  if (code.type === 'Property' && code.shorthand === true) {
    code.key = structuredClone(code.key)
    code.shorthand = false
  }
  // The name of a field is no variable.
  const field = code.type === 'MemberExpression' ? 'property' : 'key'
  return Object.entries(code).every(
    ([key, part]) =>
      key === 'parent' || (key === field && code.computed !== true) || rename(part, from, to),
  )
}

/** The statement `const byId = rows.reduce(…)` as two: one makes the `Map`, one fills it. */
export function gathered(statement: AnyNode): AnyNode[] | undefined {
  const [declarator, more] = asNodes(statement.declarations)
  const [id, init] = [asNode(declarator?.id), asNode(declarator?.init)]
  if (statement.type !== 'VariableDeclaration' || !declarator || !init || more) return undefined
  const name = id?.type === 'Identifier' ? nameOf(id) : undefined
  const [makes, loop] = stepsOf(unwrapTs(init)) ?? []
  const [first] = asNodes(makes?.declarations)
  const all = nameOf(first?.id)
  if (!name || !all || !first || !loop) return undefined
  if (all !== name && !rename(loop, all, name)) return undefined
  const own = made(declarator, { ...declarator, init: first.init })
  return [made(statement, { ...statement, kind: 'const', declarations: [own] }), loop]
}

const OVER = /^(from|fromEntries)$/

/** What something goes over in `node`: `[...all]`, `for (const one of all)`, `Object.fromEntries(all)`. */
function goneOver(node: AnyNode): AnyNode | undefined {
  if (node.type === 'SpreadElement') return asNode(node.argument)
  if (node.type === 'ForOfStatement') return asNode(node.right)
  const name = nameOf(node.callee)
  if (node.type === 'NewExpression' && name && /^(Map|Set)$/.test(name))
    return asNodes(node.arguments)[0]
  const call = methodCall(node)
  return call && OVER.test(call.name) && /^(Array|Object)$/.test(nameOf(call.on) ?? '')
    ? call.args[0]
    : undefined
}

/** `[...rows.reduce(…).values()]`: the function that fills the `Map` gives the list that is gone over. */
export function gatheredList(node: AnyNode): { at: AnyNode; other: AnyNode } | undefined {
  const over = goneOver(node)
  const at = over && unwrapTs(over)
  const listed = at && methodCall(at)
  const part =
    listed && /^(keys|values|entries)$/.test(listed.name) && !listed.args.length
      ? listed
      : undefined
  const from = at && (part ? unwrapTs(part.on) : at)
  const steps = from && stepsOf(from)
  const end = steps?.at(-1)
  const all = asNode(end?.argument)
  if (!at || !steps || !end || !all) return undefined
  const argument = part ? called(all, member(all, all, part.name)) : all
  const spread = made(all, { type: 'SpreadElement', argument })
  end.argument = made(all, { type: 'ArrayExpression', elements: [spread] })
  const body = made(at, { type: 'BlockStatement', body: steps })
  return { at, other: called(at, made(at, { type: 'ArrowFunctionExpression', params: [], body })) }
}
