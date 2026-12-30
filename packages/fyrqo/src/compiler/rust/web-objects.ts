/** Objects of the web platform that code makes itself, for a target with types: `new URLSearchParams({ page })`. */
import { type AnyNode, asNode, asNodes, isNode, unwrapTs } from '../ast.ts'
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

/** Whether a use of `name` in `node` changes the headers of the answer `name`: `res.headers.set('x-total', total)`. */
function changesAnswer(node: unknown, name: string): boolean {
  if (Array.isArray(node)) return node.some((one) => changesAnswer(one, name))
  if (!isNode(node)) return false
  const callee = node.type === 'CallExpression' ? asNode(node.callee) : undefined
  const on = callee?.type === 'MemberExpression' ? asNode(callee.object) : undefined
  if (
    isEntering(nameOf(asNode(callee?.property))) &&
    on?.type === 'MemberExpression' &&
    nameOf(asNode(on.property)) === 'headers' &&
    nameOf(unwrapTs(asNode(on.object) ?? on)) === name
  )
    return true
  return Object.entries(node).some(([key, part]) => key !== 'parent' && changesAnswer(part, name))
}

/** The parameters of `fn` whose headers it changes: who calls it has to give it an answer that nothing else uses. */
export function answersTaken(fn: AnyNode): ReadonlySet<number> {
  const taken = asNodes(fn.params).flatMap((param, i) => {
    const name = param.type === 'Identifier' ? nameOf(param) : undefined
    return name && changesAnswer(fn.body, name) ? [i] : []
  })
  return new Set(taken)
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
