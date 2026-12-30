/**
 * Functions that hand on the promise of a call without being `async`: `(id) => DB.collection('users').get(id)`. Whoever
 * calls one waits as for an async function, so the compiler takes it for one.
 */

import { type AnyNode, asNode, isNode, unwrapTs } from '../ast.ts'
import { callsGiven } from '../rust/promises.ts'
import type { EnvBound } from '../rust/typed-bound.ts'
import { type Found, isFound, linkOf, type Source } from './links.ts'
import { partIn } from './natives.ts'
import { each, nameOf } from './scan.ts'
import type { Natives } from './server-text.ts'

const FUNCTIONS = /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/

/** What the function gives, without what the functions in it give. */
function givenBy(fn: AnyNode): AnyNode[] {
  const body = asNode(fn.body)
  if (!body) return []
  if (body.type !== 'BlockStatement' && body.type !== 'FunctionBody') return callsGiven(body)
  const found: AnyNode[] = []
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) for (const one of node) walk(one)
    if (!isNode(node) || FUNCTIONS.test(node.type)) return
    if (node.type === 'ReturnStatement') found.push(...callsGiven(node.argument))
    for (const [key, part] of Object.entries(node)) if (key !== 'parent') walk(part)
  }
  walk(body)
  return found
}

/** What a chain of members and calls begins with, and the names in it: `ctx`, `platform`, `env`, `DB`, `get`. */
function rootOf(node: AnyNode): { root: AnyNode; names: string[] } {
  const names: string[] = []
  let at = unwrapTs(node)
  for (;;) {
    const next = asNode(at.type === 'CallExpression' ? at.callee : at.object)
    if ((at.type !== 'CallExpression' && at.type !== 'MemberExpression') || !next)
      return { root: at, names }
    if (at.type === 'MemberExpression') names.unshift(nameOf(at.property))
    at = unwrapTs(next)
  }
}

/**
 * Takes the functions of `sources` that hand on a promise for async ones. `methodAt`: the function of the method that the
 * name at an offset is one of, once TypeScript has said that.
 */
export function markPromises(
  sources: readonly Source[],
  natives: Natives | undefined,
  inEnv: EnvBound | undefined,
  methodAt?: (source: Source, at: number) => Found | undefined,
): void {
  const isAsync = ({ in: source, name }: Found): boolean =>
    source.scan.functions.get(name)?.node.async === true
  const isBound = (source: Source, name: string): boolean => {
    const taken = source.scan.imports.get(name)
    if (taken?.imported && natives?.taken(taken.source, taken.imported)) return true
    const link = taken ? linkOf(source, name) : { in: source, name }
    return !!natives && !!link && isFound(link) && partIn(natives, link) !== undefined
  }
  const isPromise = (source: Source, fn: AnyNode, call: AnyNode): boolean => {
    const callee = asNode(unwrapTs(call).callee)
    const property = callee?.type === 'MemberExpression' ? asNode(callee.property) : undefined
    const method = property && methodAt?.(source, property.start)
    if (method) return isAsync(method)
    const { root, names } = rootOf(call)
    if (root.type !== 'Identifier') return false
    const name = nameOf(root)
    if (names.length === 0) {
      const link = source.scan.imports.has(name) ? linkOf(source, name) : { in: source, name }
      return (
        (name === 'fetch' && !source.scan.functions.has(name)) ||
        (!!link && isFound(link) && isAsync(link))
      )
    }
    if (name === 'Promise') return names.length === 1 && names[0] === 'all'
    const env = names.indexOf('env')
    if (env >= 0 && inEnv?.(names[env + 1] ?? '')) return names.length > env + 2
    if (isBound(source, name)) return true
    // `const users = DB.collection('users')` in the function.
    let made: AnyNode | undefined
    each(fn, (part) => {
      if (part.type === 'VariableDeclarator' && nameOf(part.id) === name) made = asNode(part.init)
    })
    return made?.type === 'CallExpression' && isPromise(source, fn, made)
  }
  for (let more = true; more; ) {
    more = false
    for (const source of sources)
      for (const { node } of source.scan.functions.values()) {
        if (node.async || node.generator) continue
        if (!givenBy(node).some((call) => isPromise(source, node, call))) continue
        node.async = true
        more = true
      }
  }
}
