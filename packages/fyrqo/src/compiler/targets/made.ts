/** Nodes of a syntax tree that `respell.ts` puts in the place of others. */
import { type AnyNode, asNode, asNodes } from '../ast.ts'
import { nameOf } from '../routes.ts'

interface Made {
  readonly type: string
  readonly [part: string]: unknown
}

/** A node where `at` is. */
export const made = (at: AnyNode, node: Made): AnyNode => ({
  ...node,
  start: at.start,
  end: at.end,
})

export const named = (at: AnyNode, name: string): AnyNode => made(at, { type: 'Identifier', name })

export const member = (at: AnyNode, object: AnyNode, name: string): AnyNode =>
  made(at, {
    type: 'MemberExpression',
    object,
    property: named(at, name),
    computed: false,
    optional: false,
  })

export const called = (at: AnyNode, callee: AnyNode, args: readonly AnyNode[] = []): AnyNode =>
  made(at, { type: 'CallExpression', callee, arguments: args, optional: false })

/** `object.name(…)` without a `?.` before it, which would leave out what stands behind it as well. */
export function methodCall(
  node: unknown,
): { name: string; on: AnyNode; args: AnyNode[] } | undefined {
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

/** The place of a name that is not in the file: its type is that of its value. */
export const NOWHERE = { start: -1, end: -1 }
