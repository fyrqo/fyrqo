/**
 * Calls on an object that a package has in Duoryn as well (RFC 0051), as operations of the form: `ctx.platform.env.DB`,
 * or `DB` where the app imports it. What the object does is one function of the package's own, which gets the names of
 * the methods and their arguments.
 */

import { unwrapTs } from '../ast.ts'
import type { Value } from '../targets/form.ts'
import type { Bound } from '../targets/outside.ts'
import { type Refusal, refusedElsewhere } from '../targets/rule.ts'
import type { Node, Scope } from './emit.ts'
import { behindContext } from './request.ts'

/** An object of a package, and what its author says of its methods. */
export interface BoundObject {
  /** The package. */
  readonly to: string
  /** The paths of the methods and properties that give another part of the object, and no promise: `collection`. */
  readonly parts: ReadonlySet<string>
  /** Those that change nothing: `collection.get`. */
  readonly asks: ReadonlySet<string>
  /** The others that its Duoryn file has. `undefined`: the package doesn't say, so it has all. */
  readonly calls: ReadonlySet<string> | undefined
}

/** The object, or a part of it: what `DB.collection('users')` is. */
export interface Part {
  readonly of: BoundObject
  readonly path: string
  readonly args: Bound['args']
}

/** What is in `ctx.platform.env` by the app's `bindings`. `undefined`: nothing of theirs has this name. */
export type EnvBound = (name: string) => BoundObject | 'stays' | undefined

export const BOUND = {
  stays: refusedElsewhere(
    'an object of `bindings` whose package has no Duoryn form',
    (name: string) =>
      `\`ctx.platform.env.${name}\` comes from \`bindings\`, and its package has no form of it for this server.`,
  ),
  value: refusedElsewhere(
    'an object of `bindings` as a value',
    () =>
      'Call its methods where it stands: `await ctx.platform.env.DB.collection("users").get(id)`. The object itself is JavaScript.',
  ),
  waited: refusedElsewhere(
    'a call of an object of `bindings` without `await`',
    (path: string) => `\`${path}()\` gives a promise: write \`await\` before the call.`,
  ),
  absent: refusedElsewhere(
    'a method of an object of `bindings` that its Duoryn file does not have',
    (path: string, of: string) => `The Duoryn file of \`${of}\` has no \`${path}()\`.`,
  ),
  argument: refusedElsewhere(
    'spread arguments of a call of an object of `bindings`',
    () => 'Write each argument by itself.',
  ),
}

interface BoundEmitter {
  readonly ctx: { readonly bound?: EnvBound | undefined }
  value(node: Node, scope: Scope): Value
  fail(node: Node, refusal: Refusal): never
}

/** The object that `ctx.platform.env.NAME` is, also by another name for it. */
function inEnv(em: BoundEmitter, node: Node, scope: Scope): BoundObject | undefined {
  const name = /^platform\.env\.([\w$]+)$/.exec(behindContext(node, scope) ?? '')?.[1]
  const found = name === undefined ? undefined : em.ctx.bound?.(name)
  return found === 'stays' ? em.fail(node, BOUND.stays(name ?? '')) : found
}

/** Whether `call` is one on such an object, whatever its arguments are. */
export function isBoundCall(em: Pick<BoundEmitter, 'ctx'>, call: Node, scope: Scope): boolean {
  let on = unwrapTs(call)
  while (on.type === 'CallExpression' || on.type === 'MemberExpression') {
    const name = /^platform\.env\.([\w$]+)$/.exec(behindContext(on, scope) ?? '')?.[1]
    if (name !== undefined) return em.ctx.bound?.(name) !== undefined
    on = unwrapTs(on.type === 'CallExpression' ? on.callee : on.object)
  }
  return on.type === 'Identifier' && scope.get(on.name)?.kind === 'bound'
}

/** The part that is a property and no call: what `DB.guests` is. In `given` it has a list of its own, an empty one. */
export function partNamed(on: Part | undefined, name: string): Part | undefined {
  const path = on?.path ? `${on.path}.${name}` : name
  return on?.of.parts.has(path) ? { of: on.of, path, args: [...on.args, []] } : undefined
}

/** What `node` is of an object: the object itself, or what a method of it gives. */
export function partOf(em: BoundEmitter, node: Node, scope: Scope): Part | undefined {
  const e = unwrapTs(node)
  if (e.type === 'Identifier') {
    const b = scope.get(e.name)
    if (b?.kind === 'bound') return b.part
  }
  if (e.type === 'CallExpression') {
    const callee = unwrapTs(e.callee)
    // `database()`: a function of the package that gives the object.
    const made = callee.type === 'Identifier' ? scope.get(callee.name) : undefined
    if (made?.kind === 'bound' && !e.arguments.length) return made.part.path ? undefined : made.part
    if (callee.type !== 'MemberExpression' || callee.computed || e.optional || callee.optional)
      return undefined
    const on = partOf(em, callee.object, scope)
    if (!on || (on.path && !on.of.parts.has(on.path))) return undefined
    const given: Node[] = e.arguments
    const args = given.map((arg) =>
      arg.type === 'SpreadElement' ? em.fail(arg, BOUND.argument()) : em.value(arg, scope),
    )
    const name = String(callee.property.name)
    return { of: on.of, path: on.path ? `${on.path}.${name}` : name, args: [...on.args, args] }
  }
  if (e.type === 'MemberExpression' && !e.computed && !e.optional) {
    const part = partNamed(partOf(em, e.object, scope), String(e.property.name))
    if (part) return part
  }
  const of =
    e.type === 'MemberExpression' || e.type === 'Identifier' ? inEnv(em, e, scope) : undefined
  return of && { of, path: '', args: [] }
}

/** What `await arg` waits for, when that is a method of such an object. `says`: where the checker knows its type. */
export function boundWait(
  em: BoundEmitter,
  arg: Node,
  scope: Scope,
  says: number,
): Value | undefined {
  const part = arg.type === 'CallExpression' ? partOf(em, arg, scope) : undefined
  if (!part?.path) return undefined
  const { of, path, args } = part
  if (of.parts.has(path)) return em.fail(arg, BOUND.value())
  if (of.calls && !of.calls.has(path) && !of.asks.has(path))
    return em.fail(arg, BOUND.absent(path, of.to))
  return { op: 'bound', to: of.to, path, args, asks: of.asks.has(path), says, at: arg.start }
}

/** Refuses such an object where a value is needed. */
export function noBoundValue(em: BoundEmitter, e: Node, scope: Scope): void {
  const part = partOf(em, e, scope)
  if (!part) return
  const isCall = part.path !== '' && !part.of.parts.has(part.path)
  em.fail(e, isCall ? BOUND.waited(part.path) : BOUND.value())
}

/** Whether a value is the same wherever it stands. */
const isFixed = ({ op }: Value): boolean =>
  op === 'text' || op === 'number' || op === 'boolean' || op === 'null'

/** `const users = ctx.platform.env.DB.collection('users')`: another name for a part of such an object. */
export function boundConst(em: BoundEmitter, id: Node, init: Node, scope: Scope): boolean {
  if (id.type !== 'Identifier') return false
  const part = partOf(em, init, scope)
  if (!part || (part.path && !part.of.parts.has(part.path))) return false
  // The arguments are written again at each use of the name.
  if (!part.args.flat().every(isFixed)) em.fail(init, BOUND.value())
  scope.set(id.name, { kind: 'bound', part })
  return true
}
