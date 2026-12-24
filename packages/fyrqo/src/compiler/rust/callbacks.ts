/**
 * Which value of an `on…` prop is a function: the server has no use for it, and leaves it out. Any other is data like
 * that of every prop, so it is compiled, or stops the build with the reason (`onSale={pick(rows, isNew)}`).
 */
import { type AnyNode, asNodes, isNode, unwrapTs } from '../ast.ts'
import { FUNCTIONS } from './answers.ts'
import { type Node, Scope } from './emit.ts'

const isFunction = (n: unknown): n is AnyNode => isNode(n) && FUNCTIONS.has(n.type)

/** What a function's own statements return, and the functions they declare. */
function read(body: unknown, returned: unknown[], own: Map<string, Node>): void {
  if (Array.isArray(body)) for (const n of body) read(n, returned, own)
  if (!isNode(body)) return
  const node: Node = body
  if (isFunction(node.type === 'VariableDeclarator' ? node.init : node)) {
    if (node.id?.name) own.set(node.id.name, node.init ?? node)
    return
  }
  if (node.type === 'ReturnStatement') returned.push(node.argument)
  for (const [key, child] of Object.entries(node)) if (key !== 'parent') read(child, returned, own)
}

/** Whether `fn` gives a function when it is called with `args`, which are looked at in `scope`. */
function givesCallback(
  fn: AnyNode,
  args: readonly AnyNode[],
  scope: Scope,
  name?: string,
): boolean {
  const inner = new Scope(scope)
  // A function that calls itself is not looked into again.
  if (name !== undefined) inner.set(name, { kind: 'type' })
  for (const [i, p] of asNodes(fn.params).entries()) {
    const arg = args[i]
    if (p.type !== 'Identifier') continue
    const made = arg !== undefined && isCallback(arg, scope)
    inner.set(String(p.name), made ? { kind: 'closure', node: arg } : { kind: 'type' })
  }
  if (isNode(fn.body) && fn.body.type !== 'BlockStatement') return isCallback(fn.body, inner)
  const returned: unknown[] = []
  const own = new Map<string, Node>()
  read(fn.body, returned, own)
  for (const [local, node] of own) inner.set(local, { kind: 'closure', node })
  return returned.some((r) => isNode(r) && isCallback(r, inner))
}

/** Whether `expr` is a function, or may be one. */
export function isCallback(expr: AnyNode, scope: Scope): boolean {
  const e: Node = unwrapTs(expr)
  if (isFunction(e)) return true
  if (e.type === 'ConditionalExpression' || e.type === 'LogicalExpression')
    return [e.left, e.right, e.consequent, e.alternate].some(
      (n) => isNode(n) && isCallback(n, scope),
    )
  if (e.type === 'Identifier') return /^(closure|fn|rust)$/.test(scope.get(e.name)?.kind ?? '')
  if (e.type !== 'CallExpression') return false
  const callee: Node = unwrapTs(e.callee)
  if (callee.type === 'MemberExpression')
    return callee.property.name === 'bind' && isCallback(callee.object, scope)
  const b = callee.type === 'Identifier' ? scope.get(callee.name) : undefined
  const args = asNodes(e.arguments)
  const first = args[0]
  if (b?.kind === 'closure' && isFunction(b.node))
    return givesCallback(b.node, args, scope, callee.name)
  // Nobody can tell what other code gives: a function, when it takes one first (`debounce(save, 200)`).
  if (b?.kind === 'npm' || b?.kind === 'value' || b?.kind === 'closure')
    return first !== undefined && isCallback(first, scope)
  if (b?.kind === 'builtin' && (b.name === 'untrack' || b.name === 'batch'))
    return isFunction(first) && givesCallback(first, [], scope)
  // A function of a module, too: portable code can't return a function.
  return false
}
