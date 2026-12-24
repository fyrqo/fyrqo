/**
 * Answers in portable code: `error()`, `notFound()` and `redirect()`. One counts when it is thrown or returned, so the
 * Rust build takes it there, and in a variable that its function returns or throws. Anywhere else it would be lost:
 * the build stops. The runtime side is `fyrqo::answers` (`packages/fyrqo/src/router/answers.ts` on the TS runtime).
 */
import { type AnyNode, isNode, unwrapTs } from '../ast.ts'

/** The functions that make an answer. */
export const ANSWERS = new Set(['error', 'notFound', 'redirect'])

/** How a function of the app, or a `try` block, ends early: with an error, or with an answer that no `catch` gets. */
export const EXIT = 'fyrqo::answers::Exit'

/** The nodes that are functions. */
export const FUNCTIONS: ReadonlySet<string> = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
])

/** The expressions one of which is the value of `node`: both sides of `a ? b : c`, `a ?? b`, `a || b`, or `node`. */
export function outcomes(node: unknown): AnyNode[] {
  if (!isNode(node)) return []
  const e = unwrapTs(node)
  if (e.type === 'AwaitExpression') return outcomes(e.argument)
  if (e.type === 'ConditionalExpression')
    return [...outcomes(e.consequent), ...outcomes(e.alternate)]
  if (e.type === 'LogicalExpression')
    return [...(e.operator === '&&' ? [] : outcomes(e.left)), ...outcomes(e.right)]
  return [e]
}

/** The variables that a function's body returns or throws (`return denied`); the functions inside it have their own. */
export function leavingNames(body: unknown, names = new Set<unknown>()): Set<unknown> {
  if (Array.isArray(body)) for (const n of body) leavingNames(n, names)
  if (!isNode(body) || FUNCTIONS.has(body.type)) return names
  if (body.type === 'ReturnStatement' || body.type === 'ThrowStatement')
    for (const e of outcomes(body.argument)) if (e.type === 'Identifier') names.add(e.name)
  for (const [key, child] of Object.entries(body)) if (key !== 'parent') leavingNames(child, names)
  return names
}
