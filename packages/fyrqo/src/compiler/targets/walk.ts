/** Walks over the code of a file, as the parser gives it. */
import { type AnyNode, isNode } from '../ast.ts'
import { nameOf } from '../routes.ts'

/** The names of variables that `node` reads, without those of fields. */
export function readNames(node: unknown, out: Map<string, number>): void {
  if (Array.isArray(node)) for (const one of node) readNames(one, out)
  // A type is gone when the code runs.
  if (!isNode(node) || /^TS(Type|Interface|.*Keyword)/.test(node.type)) return
  const name = node.type === 'Identifier' ? nameOf(node) : undefined
  if (name) out.set(name, (out.get(name) ?? 0) + 1)
  const field = node.type === 'MemberExpression' ? 'property' : 'key'
  for (const [key, part] of Object.entries(node))
    if (key !== 'parent' && (key !== field || node.computed === true)) readNames(part, out)
}

/** Visits `node` and all that is in it. What `visit` puts in the place of a node is visited as well. */
export function each(node: unknown, visit: (one: AnyNode) => void): void {
  if (Array.isArray(node)) for (const one of node) each(one, visit)
  if (!isNode(node)) return
  visit(node)
  for (const [key, part] of Object.entries(node)) if (key !== 'parent') each(part, visit)
}
