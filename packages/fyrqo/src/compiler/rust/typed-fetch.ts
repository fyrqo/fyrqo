/**
 * `fetch` as operations of the form, for a target that has types. The forms are those of `fetch.ts`, whose rules say what
 * no portable code can have. What is worked out here only as it runs (the method, the names of headers) decides whether a
 * call may be made twice, so such a target needs it in the code.
 */

import { unwrapTs } from '../ast.ts'
import type { Value } from '../targets/form.ts'
import type { Received, SentHeader } from '../targets/outside.ts'
import { inEndpoint, type Refusal, refused } from '../targets/rule.ts'
import type { Node, Scope } from './emit.ts'
import { isFetchCall, isResponse } from './fetch.ts'
import { isFn } from './nodes.ts'
import { literalOf } from './options.ts'
import { behindContext } from './request.ts'
import { FETCH } from './rules/fetch.ts'

interface CallEmitter {
  value(node: Node, scope: Scope): Value
  fail(node: Node, refusal: Refusal): never
}

const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])

/** The headers of a connection, which a call never sends (`CONNECTION_HEADERS` of `server/outbound.ts`). */
const OF_CONNECTION = new Set([
  'connection',
  'content-length',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
])

/** What is read of a request's body that a target with types has no form for. */
export const BODY_READ = refused(
  'other ways to read the body of a request',
  inEndpoint(
    "import { json } from 'fyrqo/server'\nexport const POST = async (ctx: { request: Request }) => {\n  const blob = await ctx.request.blob()\n  return json(blob.size)\n}",
  ),
  () =>
    '`await ctx.request.text()`, `await ctx.request.json()` and `await ctx.request.formData()` have a form here.',
)

/** Calls of `fetch()` that a target with types has no form for. */
export const FETCH_FORM = refused(
  '`fetch()` with a method or names of headers that are worked out, or with another `signal` than `AbortSignal.timeout()`',
  inEndpoint(
    "import { json } from 'fyrqo/server'\nexport const GET = async (ctx: { params: { way: string } }) => {\n  const answer = await fetch('https://example.com', { method: ctx.params.way })\n  return json(answer.status)\n}",
  ),
  () =>
    "Write the method and the names of the headers where `fetch()` is called: `await fetch(url, { method: 'POST', headers: { authorization: token }, body: JSON.stringify(data) })`. Of a `signal`, `AbortSignal.timeout(ms)` has a form here, and `fetchPublic()` has none.",
)

/** What is read of an answer that a target with types has no form for. */
export const FETCH_ANSWER = refused(
  'other parts of the answer of `fetch()`',
  inEndpoint(
    "import { json } from 'fyrqo/server'\nexport const GET = async () => {\n  const answer = await fetch('https://example.com')\n  return json(answer.statusText)\n}",
  ),
  () =>
    'Of an answer, `ok`, `status`, `headers.get(name)`, `await answer.text()` and `await answer.json()` have a form here.',
)

/** The fields of an object that is written where it is used, by their names. */
function fieldsOf(em: CallEmitter, node: Node): [name: string, key: Node, value: Node][] {
  const object = unwrapTs(node)
  if (object.type !== 'ObjectExpression') return em.fail(node, FETCH_FORM())
  const properties: Node[] = object.properties
  return properties.map((p) => {
    const plain = p.type === 'Property' && !p.computed && !p.method && p.kind === 'init'
    const name: unknown = plain ? (p.key.name ?? p.key.value) : undefined
    return typeof name === 'string' ? [name, p.key, p.value] : em.fail(p, FETCH_FORM())
  })
}

function headersOf(em: CallEmitter, node: Node, scope: Scope): SentHeader[] {
  const out: SentHeader[] = []
  for (const [written, key, value] of fieldsOf(em, node)) {
    const name = written.toLowerCase()
    if (!/^[\w-]+$/.test(name) || out.some((one) => one.name === name))
      return em.fail(key, FETCH_FORM())
    // Its value may still do something, so nothing is left out here.
    out.push({ name, value: em.value(value, scope), sent: !OF_CONNECTION.has(name) })
  }
  return out
}

/** The `ms` of `AbortSignal.timeout(ms)`. */
function limitIn(em: CallEmitter, node: Node, scope: Scope): Node {
  const call = unwrapTs(node)
  const callee: Node | undefined =
    call.type === 'CallExpression' ? unwrapTs(call.callee) : undefined
  const isTimeout =
    callee?.type === 'MemberExpression' && !callee.computed && callee.property.name === 'timeout'
  const [ms, more] = isTimeout ? call.arguments : []
  if (!ms || more || ms.type === 'SpreadElement') return em.fail(node, FETCH_FORM())
  const of = unwrapTs(callee?.object)
  if (of.type !== 'Identifier' || of.name !== 'AbortSignal' || scope.get(of.name))
    return em.fail(node, FETCH_FORM())
  return ms
}

/** `await fetch(url, { method, headers, body })` */
function fetched(em: CallEmitter, call: Node, scope: Scope): Value {
  const [url, options, more] = call.arguments
  if (!url || more || [url, options].some((node) => node?.type === 'SpreadElement'))
    return em.fail(call, FETCH_FORM())
  if (unwrapTs(call.callee).name !== 'fetch') return em.fail(call, FETCH_FORM())
  const href = em.value(url, scope)
  let method = 'GET'
  let headers: SentHeader[] = []
  let body: Value | undefined
  let ends: Value | undefined
  for (const [name, key, value] of options ? fieldsOf(em, options) : []) {
    const written = literalOf(value)
    if (name === 'method' && typeof written === 'string') {
      // `patch` in small letters is a method of its own.
      const upper = written === 'patch' ? written : written.toUpperCase()
      method = METHODS.has(upper) ? upper : em.fail(value, FETCH_FORM())
    } else if (name === 'headers') headers = headersOf(em, value, scope)
    else if (name === 'body') body = em.value(value, scope)
    else if (name === 'signal') ends = em.value(limitIn(em, value, scope), scope)
    else if (name !== 'redirect' || written !== 'follow') return em.fail(key, FETCH_FORM())
  }
  if (body && (method === 'GET' || method === 'HEAD')) return em.fail(call, FETCH_FORM())
  return { op: 'fetch', method, url: href, headers, body, ends, at: call.start }
}

const BODY_PARTS: ReadonlyMap<string, Received['part']> = new Map([
  ['text', 'text'],
  ['json', 'json'],
  ['formData', 'form'],
])

const received = (em: CallEmitter, of: Node, scope: Scope, part: Received['part'], at: number) =>
  ({ op: 'received', of: em.value(of, scope), part, name: '', at }) satisfies Received

/** `ctx.request.text()`, `ctx.request.json()` and `ctx.request.formData()` */
function bodyRead(em: CallEmitter, call: Node, callee: Node): Value {
  const part = callee.computed ? undefined : BODY_PARTS.get(callee.property.name)
  if (!part || call.arguments.length) return em.fail(callee.property, BODY_READ())
  const of: Value = { op: 'request', part: 'body', name: '', at: call.start }
  return { op: 'received', of, part, name: '', at: call.start }
}

/** What `await arg` waits for: `fetch(url)`, `answer.text()` or `answer.json()`. */
export function fetchWait(em: CallEmitter, arg: Node, scope: Scope): Value | undefined {
  if (arg.type !== 'CallExpression') return undefined
  if (isFetchCall(arg, scope)) return fetched(em, arg, scope)
  const callee = unwrapTs(arg.callee)
  if (callee.type !== 'MemberExpression') return undefined
  if (behindContext(callee.object, scope) === 'request') return bodyRead(em, arg, callee)
  if (!isResponse(callee.object, scope)) return undefined
  const name: unknown = callee.computed ? undefined : callee.property.name
  if ((name !== 'text' && name !== 'json') || arg.arguments.length)
    return em.fail(callee.property, FETCH_ANSWER())
  return received(em, callee.object, scope, name, arg.start)
}

/** `answer.ok` and `answer.status` */
export function fetchMember(em: CallEmitter, e: Node, scope: Scope): Value | undefined {
  if (!isResponse(e.object, scope)) return undefined
  const name: unknown = e.computed ? undefined : e.property.name
  if (name === 'ok' || name === 'status')
    return received(em, e.object, scope, name, e.property.start)
  return em.fail(e.property, FETCH_ANSWER())
}

/** `answer.headers.get('etag')`, and what is no form of a call on an answer. */
export function fetchCallOn(em: CallEmitter, e: Node, scope: Scope): Value | undefined {
  if (isFetchCall(e, scope)) return em.fail(e, FETCH.waited())
  const callee = unwrapTs(e.callee)
  if (callee.type !== 'MemberExpression') return undefined
  if (isResponse(callee.object, scope)) return em.fail(callee.property, FETCH_ANSWER())
  const headers = unwrapTs(callee.object)
  if (headers.type !== 'MemberExpression' || !isResponse(headers.object, scope)) return undefined
  const name = literalOf(e.arguments[0])
  const known = !callee.computed && callee.property.name === 'get' && e.arguments.length === 1
  if (!known || headers.property.name !== 'headers' || typeof name !== 'string')
    return em.fail(callee.property, FETCH_ANSWER())
  return {
    ...received(em, headers.object, scope, 'header', e.start),
    name: name.toLowerCase(),
  }
}

/** `node` as code that waits for it has it. */
const awaited = (node: Node): Node => ({
  type: 'AwaitExpression',
  argument: node,
  start: node.start,
  end: node.end,
})

/** `Promise.all([load(1), fetch(url)])` and `Promise.all(ids.map((id) => load(id)))` behind an `await`. */
export function together(em: CallEmitter, call: Node, scope: Scope): Value {
  const [given, more] = call.arguments
  const of: Node | undefined = given && unwrapTs(given)
  const wrap = (): Node => {
    if (more || !of) return em.fail(call, FETCH.allList())
    if (of.type === 'ArrayExpression') {
      const elements: (Node | null)[] = of.elements
      const all = elements.map((el) =>
        el && el.type !== 'SpreadElement' ? awaited(el) : em.fail(el ?? of, FETCH.allHoles()),
      )
      return { ...of, elements: all }
    }
    const isMap = of.type === 'CallExpression' && unwrapTs(of.callee).property?.name === 'map'
    const back: Node | undefined = isMap && of.arguments[0] ? unwrapTs(of.arguments[0]) : undefined
    if (!back) return em.fail(call, FETCH.allList())
    if (!isFn(back)) return { ...of, arguments: [awaited(back)] }
    const body = back.body.type === 'BlockStatement' ? back.body : awaited(back.body)
    return { ...of, arguments: [{ ...back, async: false, body }] }
  }
  return { op: 'together', of: em.value(wrap(), scope), at: call.start }
}
