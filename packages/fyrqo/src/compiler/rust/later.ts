/**
 * Functions that run later than where they are made: `ctx.defer(async () => { await log(n) })`. In JavaScript such a
 * function reads the variable as it is when it runs, and in the Rust build it has a copy from when it was made. Both are
 * the same as long as nothing changes the variable after that.
 */
import { type AnyNode, asNode, isNode, unwrapTs } from '../ast.ts'
import { nameOf, patternNames, scopeNames } from '../routes.ts'
import { LOOPS } from './nodes.ts'

const holds = (outer: AnyNode, inner: AnyNode): boolean =>
  outer.start <= inner.start && inner.end <= outer.end

/** The methods that change a `Map` or a `Set` itself. No other value of portable code has one. */
export const CHANGING: ReadonlySet<string> = new Set(['set', 'add', 'delete', 'clear'])

/** The names that `node` itself gives another value, or whose `Map` or `Set` it changes. */
function changedBy(node: AnyNode): string[] {
  if (node.type === 'CallExpression') {
    const callee = asNode(node.callee)
    const method = callee && unwrapTs(callee)
    const of = asNode(method?.object)
    return of && CHANGING.has(nameOf(method?.property) ?? '') ? [nameOf(unwrapTs(of)) ?? ''] : []
  }
  if (node.type === 'UpdateExpression') return [nameOf(node.argument) ?? '']
  const target = asNode(node.left)
  return target && /^(AssignmentExpression|For(Of|In)Statement)$/.test(node.type)
    ? patternNames(unwrapTs(target), [])
    : []
}

const isFunction = (node: AnyNode | undefined): boolean =>
  node !== undefined && /Function/.test(unwrapTs(node).type)

/**
 * Whether the server has no part in `node` when it renders a component: what an event handler does, an effect, and a
 * function with a name, which portable code can't call there.
 */
export function browserOnly(node: AnyNode, parent: AnyNode): boolean {
  if (node.type === 'JSXAttribute') {
    const name = asNode(node.name)
    // `onClick`, and `on:click`.
    return /^on([A-Z]|$)/.test(String((asNode(name?.namespace) ?? name)?.name))
  }
  if (node.type === 'FunctionDeclaration') return true
  if (!isFunction(node)) return false
  const called = parent.type === 'CallExpression' ? nameOf(parent.callee) : undefined
  return parent.type === 'VariableDeclarator' || /^(effect|onMount|onCleanup)$/.test(called ?? '')
}

/** The names that `node` reads or calls. */
export function namesIn(node: AnyNode): Set<string> {
  const names = new Set<string>()
  const visit = (at: AnyNode): void => {
    if (at.type === 'Identifier') names.add(nameOf(at) ?? '')
    for (const [key, child] of Object.entries(at))
      if (key !== 'parent') for (const n of [child].flat()) if (isNode(n)) visit(n)
  }
  visit(node)
  return names
}

/** The nodes from the block of `statements` down to `inner`. */
function pathTo(inner: AnyNode, statements: readonly AnyNode[]): AnyNode[] {
  const [first] = statements
  if (!first) return []
  const path: AnyNode[] = [{ ...first, end: inner.end, type: 'BlockStatement', body: statements }]
  for (let node: AnyNode | undefined = path[0]; node && node !== inner; ) {
    node = Object.entries(node)
      .flatMap(([key, child]) => (key === 'parent' ? [] : [child].flat()))
      .filter(isNode)
      .find((child) => holds(child, inner))
    if (node) path.push(node)
  }
  return path
}

/**
 * Whether the variable `name` may get another value after the function `made`, or by it. `statements`: those of the
 * function around it. A parameter of that never changes. `skips`: what does not run at all.
 */
export function changesLater(
  name: string,
  made: AnyNode,
  statements: readonly AnyNode[],
  skips: (node: AnyNode, parent: AnyNode) => boolean = () => false,
): boolean {
  const path = pathTo(made, statements)
  const declared = path.map((n) => n !== made && scopeNames(n).includes(name)).lastIndexOf(true)
  const home = path[declared]
  if (!home) return false
  // The variables of `for (let i = 0; …; i++)` are others in each turn, copied before `i++`.
  const update = home.type === 'ForStatement' ? asNode(home.update) : undefined
  const loops = path.slice(declared + 1).filter((n) => LOOPS.has(n.type))
  const changes = (node: AnyNode): boolean =>
    changedBy(node).includes(name) &&
    !(update && holds(update, node)) &&
    (node.end > made.start || loops.some((loop) => holds(loop, node)))
  const visit = (node: AnyNode): boolean => {
    if (node !== home && scopeNames(node).includes(name)) return false
    return (
      changes(node) ||
      Object.entries(node).some(
        ([key, child]) =>
          key !== 'parent' && [child].flat().some((n) => isNode(n) && !skips(n, node) && visit(n)),
      )
    )
  }
  return visit(home)
}
