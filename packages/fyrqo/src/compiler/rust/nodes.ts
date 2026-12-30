/** Small questions about the syntax tree that several parts of the emitter ask. */

import { unwrapTs } from '../ast.ts'
import type { Node } from './emit.ts'

/** The loops that run as long as a test holds, most of them to count. */
export const COUNTING_LOOPS: ReadonlySet<string> = new Set([
  'DoWhileStatement',
  'ForStatement',
  'WhileStatement',
])

export const LOOPS: ReadonlySet<string> = new Set([...COUNTING_LOOPS, 'ForOfStatement'])

export const isFn = (n: Node): boolean =>
  n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression'

/** `structuredClone(value)`: nobody else has it, nor anything in it. */
export function isClone(node: Node): boolean {
  const e = unwrapTs(node)
  const callee = e.type === 'CallExpression' ? unwrapTs(e.callee) : undefined
  return callee?.type === 'Identifier' && callee.name === 'structuredClone'
}

export function literal(node: Node): { value: string | number | boolean | null } | undefined {
  const e = unwrapTs(node)
  if (e.type === 'Literal' && (typeof e.value !== 'object' || e.value === null) && !e.regex)
    return { value: e.value }
  if (
    e.type === 'TemplateLiteral' &&
    e.expressions.length === 0 &&
    e.quasis[0]?.value.cooked != null
  )
    return { value: e.quasis[0].value.cooked }
  return undefined
}

/** Names used anywhere inside `node` (to clone captured locals into closures). */
export function namesIn(node: Node, out = new Set<string>()): Set<string> {
  const visit = (n: unknown): void => {
    if (!n || typeof n !== 'object') return
    if (Array.isArray(n)) {
      for (const x of n) visit(x)
      return
    }
    const o = n as Node
    if (typeof o.type !== 'string') return
    if (o.type === 'Identifier' || o.type === 'JSXIdentifier') out.add(o.name)
    for (const k in o) if (k !== 'parent') visit(o[k])
  }
  visit(node)
  return out
}
