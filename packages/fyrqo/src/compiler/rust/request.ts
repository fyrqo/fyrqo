/** What an endpoint reads of its request and answers, as operations of the form, for a target that has types. */

import { unwrapTs } from '../ast.ts'
import type { RequestPart, Value } from '../targets/form.ts'
import type { Refusal } from '../targets/rule.ts'
import type { Node, Scope } from './emit.ts'
import { CONTEXT } from './rules/context.ts'

/** The names behind the context: `params.id` of `ctx.params.id`. `undefined` for what does not start at it. */
function behindContext(node: Node, scope: Scope): string | undefined {
  const path: string[] = []
  let e = unwrapTs(node)
  while (e.type === 'MemberExpression' && !e.computed) {
    path.unshift(e.property.name)
    e = unwrapTs(e.object)
  }
  return e.type === 'Identifier' && scope.get(e.name)?.kind === 'ctx' ? path.join('.') : undefined
}

const WHOLE: ReadonlyMap<string, RequestPart> = new Map([
  ['url.pathname', 'path'],
  ['request.method', 'method'],
])

/** `ctx.params.id`, `ctx.url.pathname` and `ctx.request.method`. */
export function requestPart(e: Node, scope: Scope): Value | undefined {
  const path = behindContext(e, scope)
  if (path === undefined) return undefined
  const part = WHOLE.get(path)
  const at = e.property.start
  if (part) return { op: 'request', part, name: '', at }
  const param = /^params\.(\w+)$/.exec(path)?.[1]
  return param ? { op: 'request', part: 'param', name: param, at } : undefined
}

const NAMED: ReadonlyMap<string, RequestPart> = new Map([
  ['url.searchParams.get', 'query'],
  ['request.headers.get', 'header'],
])

/** `ctx.url.searchParams.get('q')` and `ctx.request.headers.get('accept')`. */
export function requestCall(e: Node, scope: Scope): Value | undefined {
  const part = NAMED.get(behindContext(e.callee, scope) ?? '')
  const [name, more] = e.arguments
  if (!part || more || name?.type !== 'Literal' || typeof name.value !== 'string') return undefined
  return { op: 'request', part, name: name.value, at: e.start }
}

/** What `answerOf` needs of the emitter. */
interface AnswerEmitter {
  value(node: Node, scope: Scope): Value
  fail(node: Node, refusal: Refusal): never
}

/** `json(value)` and `json(value, { status })`. */
export function answerOf(em: AnswerEmitter, e: Node, scope: Scope): Value {
  const [data, init] = e.arguments
  if (!data) return em.fail(e, CONTEXT.jsonValue())
  const value = em.value(data, scope)
  if (!init) return { op: 'answer', value, status: undefined, at: e.start }
  const [only, more] = init.type === 'ObjectExpression' ? init.properties : []
  if (!only || more || only.type !== 'Property' || only.computed || only.key.name !== 'status')
    return em.fail(init, CONTEXT.jsonValue())
  return { op: 'answer', value, status: em.value(only.value, scope), at: e.start }
}
