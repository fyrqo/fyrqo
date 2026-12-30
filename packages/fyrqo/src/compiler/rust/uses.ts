/** Where a name is used, and which part of what it holds is meant there: `order.lines[0].total`. */
import { type AnyNode, asNode, isNode, unwrapTs } from '../ast.ts'
import { nameOf, scopeNames } from '../routes.ts'

/** The nodes around a use of a name, the outermost first, and the use as the last one. */
export type Path = readonly AnyNode[]

/** The names that lead from an object to a part of it. `undefined` is one that is worked out, or an item of a list. */
export type Names = readonly (string | undefined)[]

/** What TypeScript puts around an expression, parentheses and `?.` say nothing of its use. */
export const isWrapper = (node: AnyNode): boolean =>
  unwrapTs(node) !== node || node.type === 'ChainExpression'

/** Where `name` stands in `code` as a value, or `undefined` when something in it has a variable of this name too. */
export function usesOf(name: string, code: readonly AnyNode[]): Path[] | undefined {
  const uses: Path[] = []
  let shadowed = false
  const visit = (node: AnyNode, path: Path): void => {
    if (node.type === 'Identifier') {
      if (node.name === name) uses.push([...path, node])
      return
    }
    if (scopeNames(node).includes(name)) shadowed = true
    const inside = [...path, node]
    for (const [key, child] of Object.entries(node)) {
      if (key === 'parent') continue
      const isName = (key === 'property' || key === 'key') && node.computed !== true
      if (isName && node.shorthand !== true) continue
      for (const one of [child].flat()) if (isNode(one)) visit(one, inside)
    }
  }
  for (const node of code) visit(node, [])
  return shadowed ? undefined : uses
}

export const holds = (outer: AnyNode, inner: AnyNode): boolean =>
  outer.start <= inner.start && inner.end <= outer.end

/** Whether the part `key` of `node` is `inner`, or what TypeScript and parentheses put around it. */
export const isIn = (node: AnyNode, key: string, inner: AnyNode): boolean => {
  const part = asNode(node[key])
  return !!part && holds(part, inner)
}

/** The place in `path` of what is around the node at `at`, or -1. */
export function outerOf(path: Path, at: number): number {
  let next = at - 1
  for (; next >= 0; next -= 1) {
    const node = path[next]
    if (node && !isWrapper(node)) break
  }
  return next
}

export const partName = (key: unknown): string | undefined => {
  const node = asNode(key)
  return node?.type === 'Literal' ? String(node.value) : nameOf(node)
}

/** The name in `sums.all`, or `undefined` for one that is worked out. */
const partIn = (member: AnyNode): string | undefined =>
  member.computed === true && asNode(member.property)?.type !== 'Literal'
    ? undefined
    : partName(member.property)

/** The method that is called on the node at `at` of `path`, and the call. */
export function methodOn(
  path: Path,
  at: number,
): { method: string; call: AnyNode; at: number } | undefined {
  const [member, callAt] = [path[outerOf(path, at)], outerOf(path, outerOf(path, at))]
  const [call, on] = [path[callAt], path[at]]
  if (member?.type !== 'MemberExpression' || member.computed || !on) return undefined
  const method = nameOf(member.property)
  if (!method || !isIn(member, 'object', on)) return undefined
  if (call?.type !== 'CallExpression' || !isIn(call, 'callee', member)) return undefined
  return { method, call, at: callAt }
}

/** The key in `byKind.get('a')`, where it is written. */
export const keyOf = (call: AnyNode): string | undefined => {
  const [key] = Array.isArray(call.arguments) ? call.arguments : []
  return asNode(key)?.type === 'Literal' ? partName(key) : undefined
}

/** The part that a use means, and where in its path the node stands that gives it. */
export interface Part {
  readonly names: Names
  readonly at: number
  /** Something on the way may be missing: `order.address?.city`. */
  readonly loose: boolean
}

/** What the use at the end of `path` means. `isKeyed`: it is a `Map`, and `groups.get(kind)` a part of it. */
export function partOf(path: Path, isKeyed: boolean): Part {
  const names: (string | undefined)[] = []
  let at = path.length - 1
  let loose = false
  for (;;) {
    const got = isKeyed && names.length === 0 ? methodOn(path, at) : undefined
    if (got?.method === 'get') {
      names.push(keyOf(got.call))
      at = got.at
      continue
    }
    const next = outerOf(path, at)
    const [member, on] = [path[next], path[at]]
    if (member?.type !== 'MemberExpression' || !on || !isIn(member, 'object', on)) break
    if (methodOn(path, at)) break
    loose ||= member.optional === true
    names.push(partIn(member))
    at = next
  }
  return { names, at, loose }
}

/** Whether two parts of one object may be the same one, or one of them in the other. */
export const meet = (a: Names, b: Names): boolean =>
  a.every((name, i) => i >= b.length || name === undefined || b[i] === undefined || name === b[i])
