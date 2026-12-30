/** Objects of the web platform that code makes itself, for a target with types: `new URLSearchParams({ page })`. */
import { type AnyNode, unwrapTs } from '../ast.ts'
import { nameOf } from '../routes.ts'
import type { Value } from '../targets/form.ts'
import { newBytes } from './bytes.ts'
import type { Emitter, Node, Scope } from './emit.ts'
import { behindContext } from './request.ts'

/** What changes a `Map`, a `Set`, a `URLSearchParams` or `Headers`, and with how many arguments. */
export const ENTERS: ReadonlyMap<string, number> = new Map([
  ['set', 2],
  ['append', 2],
  ['add', 1],
  ['delete', 1],
  ['clear', 0],
])

type Way = 'set' | 'append' | 'add' | 'delete' | 'clear'

export const isEntering = (way: unknown): way is Way => typeof way === 'string' && ENTERS.has(way)

/** Whether it is `new URL(…)`. */
export function isNewAddress(node: AnyNode): boolean {
  const e = unwrapTs(node)
  return e.type === 'NewExpression' && nameOf(e.callee) === 'URL'
}

/** Whether it is `new URLSearchParams(…)` or `new Headers(…)`: names with values, which the code may change. */
export function isNewPairs(node: AnyNode): boolean {
  const e = unwrapTs(node)
  const name = e.type === 'NewExpression' ? nameOf(e.callee) : undefined
  return name === 'URLSearchParams' || name === 'Headers'
}

/** `new URLSearchParams(from)`, `new Headers(from)`, and `new URL(from, base)` */
export function webObject(
  em: Pick<Emitter, 'args' | 'arity' | 'value'>,
  e: Node,
  scope: Scope,
): Value | undefined {
  const name = nameOf(e.callee)
  if (name === undefined || scope.get(name)) return undefined
  const [from]: Node[] = e.arguments
  if (name === 'URLSearchParams' || name === 'Headers') {
    if (from) em.arity(e, 1, `new ${name}()`)
    const op = name === 'Headers' ? 'headers' : 'query'
    return { op, from: from && em.value(from, scope), at: e.start }
  }
  return name === 'URL' ? address(em, e, false, scope) : newBytes(em, e, scope)
}

/** `new URL(from, base)`, or whether that works: `URL.canParse(from, base)`. */
export function address(
  em: Pick<Emitter, 'arity' | 'value'>,
  e: Node,
  asks: boolean,
  scope: Scope,
): Value | undefined {
  const [from, base]: Node[] = e.arguments
  if (!from) return undefined
  em.arity(e, 2, asks ? 'URL.canParse()' : 'new URL()')
  if (!asks && !base && behindContext(from, scope) === 'request.url') return { op: 'asked' }
  const at = e.start
  return {
    op: 'address',
    from: em.value(from, scope),
    base: base && em.value(base, scope),
    asks,
    at,
  }
}
