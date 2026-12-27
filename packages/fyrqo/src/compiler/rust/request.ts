/** What an endpoint reads of its request and answers, as operations of the form, for a target that has types. */

import { unwrapTs } from '../ast.ts'
import type { Answer, RequestPart, Value } from '../targets/form.ts'
import { inEndpoint, type Refusal, refused } from '../targets/rule.ts'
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
  ['cookies.get', 'cookie'],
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

type Init = Pick<Answer, 'status' | 'headers'>

/** Options of an answer that a target with types has no form for. */
export const ANSWER_INIT = refused(
  'options of an answer other than a status and headers with plain names',
  inEndpoint(
    "import { json } from 'fyrqo/server'\nexport const GET = () => json({ a: 1 }, { headers: [['x-a', '1']] })",
  ),
  () =>
    "Write the status and the headers where the answer is made: `{ status: 201, headers: { 'cache-control': 'no-store' } }`. Headers of the connection and `set-cookie` have no form here.",
)

/** Headers that belong to the connection or are made by the server, and one that may stand there several times. */
const NOT_HERE = new Set([
  'connection',
  'content-length',
  'keep-alive',
  'set-cookie',
  'trailer',
  'transfer-encoding',
  'upgrade',
])

/** `{ status, headers: { 'cache-control': 'no-store' } }` as it is written. */
function initOf(em: AnswerEmitter, node: Node | undefined, scope: Scope): Init {
  const init: { status: Value | undefined; headers: Answer['headers'][number][] } = {
    status: undefined,
    headers: [],
  }
  /** The fields of an object with plain names. */
  const fields = (of: Node): { name: string; value: Node }[] => {
    const object = unwrapTs(of)
    if (object.type !== 'ObjectExpression') return em.fail(of, ANSWER_INIT())
    return object.properties.map((p: Node) => {
      const name: unknown = p.key?.name ?? p.key?.value
      if (
        p.type !== 'Property' ||
        p.computed ||
        p.method ||
        p.kind !== 'init' ||
        typeof name !== 'string'
      )
        return em.fail(p, ANSWER_INIT())
      return { name, value: p.value }
    })
  }
  for (const { name, value } of node ? fields(node) : []) {
    if (name === 'status') init.status = em.value(value, scope)
    else if (name !== 'headers') return em.fail(value, ANSWER_INIT())
    else
      for (const field of fields(value)) {
        const header = field.name.toLowerCase()
        const twice = init.headers.some((h) => h.name === header)
        if (twice || NOT_HERE.has(header) || !/^[\w-]+$/.test(header))
          return em.fail(field.value, ANSWER_INIT())
        init.headers.push({ name: header, value: em.value(field.value, scope) })
      }
  }
  return init
}

/** `json(value)` and `json(value, init)`. */
export function answerOf(em: AnswerEmitter, e: Node, scope: Scope): Value {
  const [data, init] = e.arguments
  if (!data) return em.fail(e, CONTEXT.jsonValue())
  const value = em.value(data, scope)
  return { op: 'answer', as: 'json', value, ...initOf(em, init, scope), at: e.start }
}

/** `new Response(text, init)`, or `undefined` for what makes something else. */
export function responseValue(em: AnswerEmitter, e: Node, scope: Scope): Value | undefined {
  if (e.callee.type !== 'Identifier' || e.callee.name !== 'Response' || scope.get('Response'))
    return undefined
  const [data, init] = e.arguments
  const empty = !data || (data.type === 'Literal' && data.value === null && !data.regex)
  const value = empty ? undefined : em.value(data, scope)
  return { op: 'answer', as: 'text', value, ...initOf(em, init, scope), at: e.start }
}
