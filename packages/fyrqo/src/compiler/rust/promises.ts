/**
 * Calls of async functions in portable code. JavaScript goes on past a call that nothing waits for, and past its
 * error; compiled Rust runs a call where it is written. So one is portable where its promise is waited for or handed
 * on, and stops the build anywhere else.
 */
import { type AnyNode, asNodes, isNode, unwrapTs } from '../ast.ts'

/** The calls whose promise is what `node` gives: both sides of `a ? f() : g()`, and the right one of `a && f()`. */
export function callsGiven(node: unknown): AnyNode[] {
  if (!isNode(node)) return []
  const e = unwrapTs(node)
  if (e.type === 'ConditionalExpression')
    return [...callsGiven(e.consequent), ...callsGiven(e.alternate)]
  if (e.type === 'LogicalExpression') return callsGiven(e.right)
  return e.type === 'CallExpression' ? [e] : []
}

/**
 * What a page waits for in `node`, a value that it shows: the calls whose promise it gives, alone or in a list, and
 * the functions that give what is shown (`ids.map((id) => load(id))`, the child of a `<For>`).
 */
export function shownIn(node: unknown): AnyNode[] {
  if (!isNode(node)) return []
  const e = unwrapTs(node)
  switch (e.type) {
    case 'ConditionalExpression':
      return [...shownIn(e.consequent), ...shownIn(e.alternate)]
    case 'LogicalExpression':
      return shownIn(e.right)
    case 'ArrayExpression':
      return asNodes(e.elements).flatMap(shownIn)
    case 'SpreadElement':
      return shownIn(e.argument)
    case 'ChainExpression':
      return shownIn(e.expression)
    case 'CallExpression':
      return itemsOf(e) ?? [e]
    case 'ArrowFunctionExpression':
    case 'FunctionExpression':
      return [e]
    default:
      return []
  }
}

/** The function that gives each item of `list.map(…)`. */
function itemsOf(call: AnyNode): AnyNode[] | undefined {
  const callee = isNode(call.callee) ? unwrapTs(call.callee) : undefined
  if (callee?.type !== 'MemberExpression' || callee.computed || !isNode(callee.property))
    return undefined
  const { name } = callee.property
  if (name !== 'map' && name !== 'flatMap') return undefined
  return asNodes(call.arguments).slice(0, 1).map(unwrapTs)
}

/** The methods of a promise, which wait for it, and what to write instead. */
export const PROMISE_METHODS: ReadonlyMap<string, string> = new Map([
  ['then', '`await` the call, and go on with its value.'],
  [
    'catch',
    '`await` the call in a `try`, and handle its error in the `catch` block. An error in the work of `ctx.defer(…)` goes to the log by itself.',
  ],
  ['finally', '`await` the call in a `try`, and write the rest into its `finally` block.'],
])

/** The build error for a call of `name` that nothing waits for. `inAsync`: the code around it could wait. */
export const notWaitedFor = (name: string, inAsync: boolean): string =>
  inAsync
    ? `Nothing waits for \`${name}()\` here. JavaScript goes on without it, and the Rust server can't: write \`await ${name}(…)\`. Work that goes on after the answer is \`ctx.defer(${name}(…))\`, data that a page streams is \`defer(${name}(…))\`, and several run at once in \`await Promise.all([…])\`.`
    : `\`${name}()\` is async, and nothing can wait for it here: write \`await ${name}(…)\` in an \`async\` function. What a constant of the module would wait for, load in the function that uses it.`
