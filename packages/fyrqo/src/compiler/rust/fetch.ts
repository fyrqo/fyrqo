/**
 * `fetch` in portable code (RFC 0025): the forms the Rust build accepts, and a message that names what to write
 * instead for each one it refuses. A form outside the subset stops the build; nothing is accepted and then done
 * differently. The runtime side is `fyrqo::fetch` (and `packages/fyrqo/src/server/outbound.ts` on the TS runtime).
 *
 * - `await fetch(url)`, `await fetch(url, { method, headers, body, signal, redirect: 'follow' })`: the options an
 *   object literal, `headers` one too, `body` text (`JSON.stringify(…)`, a string), `signal` the request's
 *   (`ctx.request.signal`), a job's (`ctx.signal`) or `AbortSignal.timeout(ms)`.
 * - on the response: `ok`, `status`, `statusText`, `headers.get(name)`, `await res.text()`, `await res.json()`.
 * - `await Promise.all([…])` over calls: they run at once.
 *
 * `fetchPublic` from `fyrqo/server` takes and gives the same.
 */

import { unwrapTs } from '../ast.ts'
import type { Refusal } from '../targets/rule.ts'
import { EXIT } from './answers.ts'
import type { Node, Scope } from './emit.ts'
import { FETCH } from './rules/fetch.ts'

/** What this module needs of the emitter. */
export interface FetchEmitter {
  expr(node: Node, scope: Scope): string
  fail(node: Node, refusal: Refusal): never
  /** `await node`, as the emitter compiles it. */
  awaited(node: Node, scope: Scope): string
}

const U = 'fyrqo::Value::Undefined'
const BODY_TYPES = new Set([
  'FormData',
  'Blob',
  'File',
  'URLSearchParams',
  'ArrayBuffer',
  'Uint8Array',
  'DataView',
  'ReadableStream',
])

/** A call of `fetchPublic`, under whatever name the module imports it. */
function isPublicCall(call: Node, scope: Scope): boolean {
  const callee = unwrapTs(call.callee)
  const b = callee.type === 'Identifier' ? scope.get(callee.name) : undefined
  return b?.kind === 'builtin' && b.name === 'fetchPublic'
}

/** `fetch(…)`: a call of the global (no binding of the same name in scope), or of `fetchPublic`. */
export function isFetchCall(node: Node, scope: Scope): boolean {
  const e = unwrapTs(node)
  if (e.type !== 'CallExpression') return false
  const callee = unwrapTs(e.callee)
  if (callee.type !== 'Identifier') return false
  return (callee.name === 'fetch' && !scope.get('fetch')) || isPublicCall(e, scope)
}

/** A fetch response: a variable that holds one, or `(await fetch(…))`. */
export function isResponse(node: Node, scope: Scope): boolean {
  const e = unwrapTs(node)
  if (e.type === 'Identifier') {
    const b = scope.get(e.name)
    return b?.kind === 'value' && b.response === true
  }
  return e.type === 'AwaitExpression' && isFetchCall(e.argument, scope)
}

/** What ends a call early: the request's own signal (`ctx`), or the `ms` of an `AbortSignal.timeout(ms)`. */
type Signal = { ctx: string } | { ms: string }

/**
 * `signal`: the request's own (the call ends when the visitor leaves), the job's own (`ctx.signal`), or
 * `AbortSignal.timeout(ms)`.
 */
function signal(em: FetchEmitter, node: Node, scope: Scope): Signal {
  const e = unwrapTs(node)
  if (e.type === 'MemberExpression' && !e.computed && e.property.name === 'signal') {
    const of = unwrapTs(e.object)
    const request = of.type === 'MemberExpression' && !of.computed && of.property.name === 'request'
    const root = request ? unwrapTs(of.object) : of
    const ctx = root.type === 'Identifier' ? scope.get(root.name) : undefined
    // The Rust host drops a job, and its calls with it, when its time is up: nothing to pass.
    if (ctx?.kind === 'ctx') return request ? { ctx: ctx.variable } : { ms: U }
  }
  if (e.type === 'CallExpression') {
    const callee = unwrapTs(e.callee)
    const named =
      callee.type === 'MemberExpression' &&
      !callee.computed &&
      unwrapTs(callee.object).type === 'Identifier' &&
      unwrapTs(callee.object).name === 'AbortSignal' &&
      !scope.get('AbortSignal')
    if (named && callee.property.name === 'timeout' && e.arguments.length === 1)
      return { ms: em.expr(e.arguments[0], scope) }
  }
  return em.fail(e, FETCH.signal())
}

/** The options object: `{ method, headers, body }` as a value, and the signal. */
function options(em: FetchEmitter, node: Node | undefined, scope: Scope): [string, Signal] {
  let until: Signal = { ms: U }
  if (!node) return [U, until]
  const o = unwrapTs(node)
  if (o.type !== 'ObjectExpression') em.fail(o, FETCH.optionsVariable())
  const fields: string[] = []
  const properties: Node[] = o.properties
  for (const p of properties) {
    if (p.type === 'SpreadElement' || p.computed || p.kind !== 'init' || p.method)
      em.fail(p, FETCH.optionsSpread())
    const key: string = p.key.type === 'Identifier' ? p.key.name : String(p.key.value)
    const value = unwrapTs(p.value)
    if (key === 'signal') until = signal(em, value, scope)
    else if (key === 'redirect') {
      if (value.type !== 'Literal' || value.value !== 'follow') em.fail(value, FETCH.redirect())
    } else if (key === 'headers') {
      if (value.type !== 'ObjectExpression') em.fail(value, FETCH.headers())
      fields.push(`("headers", ${em.expr(value, scope)})`)
    } else if (key === 'body') {
      if (value.type === 'NewExpression' && BODY_TYPES.has(unwrapTs(value.callee).name))
        em.fail(value, FETCH.body(unwrapTs(value.callee).name))
      fields.push(`("body", ${em.expr(value, scope)})`)
    } else if (key === 'method') fields.push(`("method", ${em.expr(value, scope)})`)
    else em.fail(p, FETCH.option(key))
  }
  return [fields.length ? `fyrqo::Value::object(vec![${fields.join(', ')}])` : U, until]
}

/** `await fetch(url, options)`. */
export function fetchCall(em: FetchEmitter, call: Node, scope: Scope): string {
  const args: Node[] = call.arguments
  const [first, init, extra] = args
  if (args.some((a) => a.type === 'SpreadElement')) em.fail(call, FETCH.spread())
  if (!first) return em.fail(call, FETCH.noUrl())
  if (extra) em.fail(extra, FETCH.extra())
  const url = unwrapTs(first)
  if (url.type === 'NewExpression') {
    const name = unwrapTs(url.callee).name
    if (name === 'Request') em.fail(url, FETCH.request())
    if (name === 'URL') em.fail(url, FETCH.url())
  }
  const [value, until] = options(em, init, scope)
  const target = `&${em.expr(url, scope)}, &${value}`
  const name = isPublicCall(call, scope) ? 'fetch_public' : 'fetch'
  return 'ctx' in until
    ? `fyrqo::fetch::${name}_for(&${until.ctx}, ${target}).await?`
    : `fyrqo::fetch::${name}(${target}, &${until.ms}).await?`
}

/** Stops the build on a member of a response outside the subset; the portable ones go on as plain reads. */
export function responseMember(em: FetchEmitter, e: Node, scope: Scope): void {
  if (e.computed || !isResponse(e.object, scope)) return
  const prop: string = e.property.name
  if (prop === 'ok' || prop === 'status' || prop === 'statusText') return
  if (prop === 'headers') em.fail(e, FETCH.responseHeaders())
  if (prop === 'body') em.fail(e, FETCH.responseStream())
  em.fail(e, FETCH.responseMember(prop))
}

/** `await res.text()` / `await res.json()`, or `undefined` when `call` is no such read. */
export function responseRead(em: FetchEmitter, call: Node, scope: Scope): string | undefined {
  const callee = unwrapTs(call.callee)
  if (callee.type !== 'MemberExpression' || callee.computed) return undefined
  const m: string = callee.property.name
  if ((m !== 'text' && m !== 'json') || !isResponse(callee.object, scope)) return undefined
  if (call.arguments.length > 0) em.fail(call.arguments[0], FETCH.noArguments(m))
  return `fyrqo::fetch::${m}(&${em.expr(callee.object, scope)}).await?`
}

/** A method call on a response or its headers outside an `await` of a read: `headers.get`, or a refusal. */
export function responseCall(em: FetchEmitter, call: Node, scope: Scope): string | undefined {
  const callee = unwrapTs(call.callee)
  if (callee.type !== 'MemberExpression' || callee.computed) return undefined
  const m: string = callee.property.name
  const holder = unwrapTs(callee.object)
  if (
    holder.type === 'MemberExpression' &&
    !holder.computed &&
    holder.property.name === 'headers'
  ) {
    if (!isResponse(holder.object, scope)) return undefined
    if (m !== 'get') em.fail(callee.property, FETCH.headersMethod(m))
    if (call.arguments.length !== 1) em.fail(call, FETCH.headerName())
    return `fyrqo::fetch::header(&${em.expr(holder.object, scope)}, &${em.expr(call.arguments[0], scope)})?`
  }
  if (isFetchCall(holder, scope) && m === 'then') em.fail(callee.property, FETCH.chained())
  if (!isResponse(holder, scope)) return undefined
  if (m === 'text' || m === 'json') em.fail(call, FETCH.bodyAwait(m))
  if (m === 'arrayBuffer' || m === 'blob' || m === 'bytes' || m === 'formData')
    em.fail(callee.property, FETCH.bodyBytes(m))
  if (m === 'clone') em.fail(callee.property, FETCH.clone())
  return em.fail(callee.property, FETCH.responseMethod(m))
}

/** `await Promise.all([a, b, …])`: each element awaited in a task of its own, all at once. */
export function promiseAll(em: FetchEmitter, call: Node, scope: Scope): string {
  const list = call.arguments[0] ? unwrapTs(call.arguments[0]) : undefined
  if (list?.type !== 'ArrayExpression' || call.arguments.length !== 1)
    return em.fail(call, FETCH.allList())
  const elements: (Node | null)[] = list.elements
  const tasks = elements.map((el) => {
    if (!el || el.type === 'SpreadElement') return em.fail(el ?? list, FETCH.allHoles())
    return `Box::pin(async { Ok::<fyrqo::Value, ${EXIT}>(${em.awaited(el, scope)}) }) as fyrqo::BoxFuture<'_, fyrqo::Result<fyrqo::Value, ${EXIT}>>`
  })
  return `fyrqo::js::all(vec![${tasks.join(', ')}]).await?`
}

/** `Promise.all(…)` with no binding named `Promise`. */
export function isPromiseAll(node: Node, scope: Scope): boolean {
  const e = unwrapTs(node)
  if (e.type !== 'CallExpression') return false
  const callee = unwrapTs(e.callee)
  if (callee.type !== 'MemberExpression' || callee.computed) return false
  const obj = unwrapTs(callee.object)
  return (
    obj.type === 'Identifier' &&
    obj.name === 'Promise' &&
    !scope.get('Promise') &&
    callee.property.name === 'all'
  )
}

/**
 * The names a declaration binds to fetch responses: `const res = await fetch(…)`, and the items of
 * `const [a, b] = await Promise.all([fetch(x), fetch(y)])` that are calls of `fetch`.
 */
export function responseNames(id: Node, init: Node, scope: Scope): string[] {
  const value = unwrapTs(init)
  if (value.type !== 'AwaitExpression') return []
  if (id.type === 'Identifier') return isFetchCall(value.argument, scope) ? [id.name] : []
  if (id.type !== 'ArrayPattern' || !isPromiseAll(value.argument, scope)) return []
  const list = unwrapTs(unwrapTs(value.argument).arguments[0])
  const items: (Node | null)[] = list?.type === 'ArrayExpression' ? list.elements : []
  const names: (Node | null)[] = id.elements
  return names.flatMap((el, i) => {
    const item = items[i]
    return el?.type === 'Identifier' && item && isFetchCall(item, scope) ? [el.name] : []
  })
}
