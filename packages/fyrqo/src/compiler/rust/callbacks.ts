/**
 * Which value of an `on…` prop is a function. The server never runs it, so its code is not compiled: a component only
 * sees that it is there (`props.onClear && <button>`). Any other is data like that of every prop, so it is compiled, or
 * stops the build with the reason (`onSale={pick(rows, isNew)}`).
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

/** The names in scope at a place of `file`. */
interface Place {
  scope: Scope
  file: string
}

/** Whether `fn`, a function of the place `own`, gives a function when it is called with `args` at the place `at`. */
function givesCallback(
  fn: AnyNode,
  args: readonly AnyNode[],
  at: Place,
  own: Place = at,
  name?: string,
): boolean {
  const inner = new Scope(own.scope)
  // A function that calls itself is not looked into again.
  if (name !== undefined) inner.set(name, { kind: 'type' })
  for (const [i, p] of asNodes(fn.params).entries()) {
    const arg = args[i]
    if (p.type !== 'Identifier') continue
    const made = arg !== undefined && isCallback(arg, at)
    inner.set(String(p.name), made ? { kind: 'closure', node: arg } : { kind: 'type' })
  }
  const body: Place = { scope: inner, file: own.file }
  if (isNode(fn.body) && fn.body.type !== 'BlockStatement') return isCallback(fn.body, body)
  const returned: unknown[] = []
  const declared = new Map<string, Node>()
  read(fn.body, returned, declared)
  for (const [local, node] of declared) inner.set(local, { kind: 'closure', node })
  return returned.some((r) => isNode(r) && isCallback(r, body))
}

/** Whether `expr` is a function, or may be one. */
export function isCallback(expr: AnyNode, at: Place): boolean {
  const { scope, file } = at
  const e: Node = unwrapTs(expr)
  if (isFunction(e)) return true
  if (e.type === 'ConditionalExpression' || e.type === 'LogicalExpression')
    return [e.left, e.right, e.consequent, e.alternate].some((n) => isNode(n) && isCallback(n, at))
  if (e.type === 'Identifier') return /^(closure|fn|rust)$/.test(scope.get(e.name)?.kind ?? '')
  if (e.type !== 'CallExpression') return false
  const callee: Node = unwrapTs(e.callee)
  if (callee.type === 'MemberExpression')
    return callee.property.name === 'bind' && isCallback(callee.object, at)
  const b = callee.type === 'Identifier' ? scope.get(callee.name) : undefined
  const args = asNodes(e.arguments)
  const first = args[0]
  if (b?.kind === 'closure' && isFunction(b.node))
    return givesCallback(b.node, args, at, at, callee.name)
  if (b?.kind === 'fn' && b.source && !b.async) {
    const { fn, file: of } = b.source
    return givesCallback(
      fn,
      args,
      at,
      of === file ? at : { scope: new Scope(), file: of },
      callee.name,
    )
  }
  // Nobody can tell what other code gives: a function, when it takes one first (`debounce(save, 200)`).
  if (b?.kind === 'npm' || b?.kind === 'value' || b?.kind === 'closure')
    return first !== undefined && isCallback(first, at)
  if (b?.kind === 'builtin' && (b.name === 'untrack' || b.name === 'batch'))
    return isFunction(first) && givesCallback(first, [], at)
  return false
}

/** The value `expr` of an `on…` prop, where a node `BrowserFunction` stands for each function. */
export function forComponent(expr: AnyNode, at: Place): Node {
  const e: Node = unwrapTs(expr)
  if (!isCallback(e, at)) return e
  const { start, end } = e
  const there: Node = { type: 'BrowserFunction', start, end }
  if (e.type === 'ConditionalExpression') {
    const consequent = forComponent(e.consequent, at)
    const alternate = forComponent(e.alternate, at)
    // Whichever it is, a function is there.
    const both = consequent.type === there.type && alternate.type === there.type
    return both ? there : { ...e, consequent, alternate }
  }
  // What stands before `??` and `||` is one as well when it is there at all.
  if (e.type === 'LogicalExpression' && e.operator === '&&')
    return { ...e, left: forComponent(e.left, at), right: forComponent(e.right, at) }
  return there
}
