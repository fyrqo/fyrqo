/**
 * Calls of async functions in portable code. JavaScript goes on past a call that nothing waits for, and past its
 * error; compiled Rust runs a call where it is written. So one is portable where its promise is waited for or handed
 * on, and stops the build anywhere else.
 */
import { type AnyNode, isNode, unwrapTs } from '../ast.ts'

/** The calls whose promise is what `node` gives: both sides of `a ? f() : g()`, and the right one of `a && f()`. */
export function callsGiven(node: unknown): AnyNode[] {
  if (!isNode(node)) return []
  const e = unwrapTs(node)
  if (e.type === 'ConditionalExpression')
    return [...callsGiven(e.consequent), ...callsGiven(e.alternate)]
  if (e.type === 'LogicalExpression') return callsGiven(e.right)
  return e.type === 'CallExpression' ? [e] : []
}

/** The build error for a call of `name` that nothing waits for. `inAsync`: the code around it could wait. */
export const notWaitedFor = (name: string, inAsync: boolean): string =>
  inAsync
    ? `Nothing waits for \`${name}()\` here. JavaScript goes on without it, and the Rust server can't: write \`await ${name}(…)\`. Work that goes on after the answer is \`ctx.defer(${name}(…))\`, data that a page streams is \`defer(${name}(…))\`, and several run at once in \`await Promise.all([…])\`.`
    : `\`${name}()\` is async, and nothing can wait for it here: write \`await ${name}(…)\` in an \`async\` function. What a constant of the module would wait for, load in the function that uses it.`
