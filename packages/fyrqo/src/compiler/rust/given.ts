/**
 * What Fyrqo gives, in portable code: which call, wait or statement is about the request, a store, a binding, a
 * connection or a crate of the app, and the Rust of it. The modules it asks know one of these each.
 */

import { unwrapTs } from '../ast.ts'
import { type BindingEmitter, bindingCall } from './bindings.ts'
import { type ChannelEmitter, channelCall } from './channels.ts'
import { type ConnectionEmitter, connCall } from './connections.ts'
import { type ConsoleEmitter, logged } from './console.ts'
import {
  type ContextEmitter,
  cookieOrSessionCall,
  ctxName,
  deferCall,
  namedStoreCall,
} from './context.ts'
import type { Binding, EmitContext, FnState, Node, Scope } from './emit.ts'
import { functionName, REQUEST } from './exports.ts'
import {
  type FetchEmitter,
  fetchCall,
  isFetchCall,
  isPromiseAll,
  promiseAll,
  responseCall,
  responseRead,
} from './fetch.ts'
import { formField } from './forms.ts'
import { i18nCall, type LocaleEmitter } from './i18n.ts'
import { captures } from './names.ts'
import { rustStr } from './print.ts'
import type { Origin } from './reads.ts'
import { CONTEXT } from './rules/context.ts'
import { sessionWait } from './session.ts'
import { webhookCall } from './webhooks.ts'

/** What this module needs of the emitter, besides what those need that it asks. */
export interface GivenEmitter
  extends BindingEmitter,
    ChannelEmitter,
    ConnectionEmitter,
    ConsoleEmitter,
    ContextEmitter,
    FetchEmitter,
    LocaleEmitter {
  readonly ctx: EmitContext
  readonly fn: FnState
  waits(node: Node | null | undefined): void
  /** The `Result` of an async function's call `e`, which something has to wait for. */
  settled(e: Node, code: string): string
}

const U = 'fyrqo::Value::Undefined'

/** Whether a name is the app's, a package's, or neither. */
export const originIn =
  (scope: Scope) =>
  (name: string): Origin => {
    const b = scope.get(name)
    return b && (b.kind === 'npm' ? 'package' : 'app')
  }

/** A call of a function of `fyrqo` that gives a value: `t()`, `formatNumber()`, `href()`. `undefined` for others. */
export function givenBuiltin(
  em: GivenEmitter,
  name: string,
  e: Node,
  scope: Scope,
): string | undefined {
  if (name.startsWith('i18n.')) return i18nCall(em, name.slice(5), e, scope)
  if (name.startsWith('fmt.')) {
    const f = name.slice(4)
    if (!['number', 'plural', 'date', 'toTime', 'bytes'].includes(f))
      em.fail(e, CONTEXT.otherFormat(f))
    return `fyrqo::fmt::${f.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)}(&[${em.texts(e, scope).join(', ')}])?`
  }
  if (name === 'defer') return deferred(em, e, scope)
  if (name === 'sleep') {
    const args = em.texts(e, scope)
    return `${em.settled(e, `fyrqo::js::sleep(&${args[0] ?? U}, ${args[1] ?? U})`)}?`
  }
  if (name === 'href') {
    const args = em.texts(e, scope)
    const link = `fyrqo::router::href(&${args[0] ?? U}, &${args[1] ?? U}, &${args[2] ?? U})?`
    // The fourth one is of the build (`slashedLinks`), in an app with `trailingSlash: 'always'`.
    return `fyrqo::Value::str(${args[3] ? `fyrqo::router::closed(${link})` : link})`
  }
  return undefined
}

/** A call of what Fyrqo gives by a name of its own: a connection, a response, cookies, the session, `ctx`. */
export function givenCall(
  em: GivenEmitter,
  e: Node,
  callee: Node,
  scope: Scope,
): string | undefined {
  const call =
    channelCall(em, e, callee, scope) ||
    connCall(em, e, callee, scope) ||
    responseCall(em, e, scope) ||
    cookieOrSessionCall(em, e, callee, scope)
  if (call) return call
  const method = callee.property.name as string
  const obj = unwrapTs(callee.object)
  // `ctx.audit(event, details)`: a statement, `undefined` as a value.
  const holder = obj.type === 'Identifier' ? scope.get(obj.name) : undefined
  if (method === 'defer' && holder?.kind === 'ctx') return deferCall(em, e, holder.variable, scope)
  if (method === 'audit' && holder?.kind === 'ctx') {
    const c = holder.variable
    const [event, details] = em.texts(e, scope)
    return `{ ${c}.audit(&${event ?? 'fyrqo::Value::Undefined'}.to_js_string(), ${details ?? 'fyrqo::Value::Undefined'}); fyrqo::Value::Undefined }`
  }
  return undefined
}

/** `await` of what Fyrqo gives: a binding, a store, `fetch`, the request. */
export function givenWait(em: GivenEmitter, e: Node, arg: Node, scope: Scope): string | undefined {
  const binding = bindingCall(em, arg, scope)
  if (binding) return binding
  if (isFetchCall(arg, scope)) return fetchCall(em, arg, scope)
  if (isPromiseAll(arg, scope)) return promiseAll(em, arg, scope)
  const read = arg.type === 'CallExpression' ? responseRead(em, arg, scope) : undefined
  if (read) return read
  if (arg.type === 'CallExpression') {
    const session = sessionWait(em, arg, scope)
    if (session) return session
    const callee = unwrapTs(arg.callee)
    if (callee.type === 'Identifier') {
      const b = scope.get(callee.name)
      if (b?.kind === 'builtin' && (b.name === 'revalidatePath' || b.name === 'revalidateTag')) {
        const c = ctxName(em, scope, e)
        const method = b.name === 'revalidatePath' ? 'revalidate_path' : 'revalidate_tag'
        return `{ ${c}.${method}(&${em.texts(arg, scope)[0]}.to_js_string()).await; fyrqo::Value::Undefined }`
      }
      if (b?.kind === 'builtin' && (b.name === 'sign' || b.name === 'verifyWebhook'))
        return webhookCall(em, b.name, arg, scope)
    }
    // await ctx.kvs.<name>.get(k) …, ctx.dbs.<name>.query(sql, params) …: the named stores.
    const named = callee.type === 'MemberExpression' ? namedStoreCall(em, arg, scope) : undefined
    if (named) return named
    // await ctx.kv.get(k) / set(k, v, opts) / delete(k), ctx.db.query(sql, params) / run(...)
    if (callee.type === 'MemberExpression' && !callee.computed) {
      const store = unwrapTs(callee.object)
      if (
        store.type === 'MemberExpression' &&
        !store.computed &&
        (store.property.name === 'kv' ||
          store.property.name === 'db' ||
          store.property.name === 'files' ||
          store.property.name === 'jobs')
      ) {
        const root = unwrapTs(store.object)
        const b = root.type === 'Identifier' ? scope.get(root.name) : undefined
        if (b?.kind === 'ctx') {
          const m = `${store.property.name}.${callee.property.name}`
          if (m === 'db.transaction') em.fail(callee.property, CONTEXT.transaction())
          const a = em.texts(arg, scope)
          const u = 'fyrqo::Value::Undefined'
          const calls: Record<string, string> = {
            'kv.get': `${b.variable}.kv_get(&${a[0] ?? u})`,
            'kv.set': `${b.variable}.kv_set(&${a[0] ?? u}, &${a[1] ?? u}, &${a[2] ?? u})`,
            'kv.delete': `${b.variable}.kv_delete(&${a[0] ?? u})`,
            'db.query': `${b.variable}.db_query(&${a[0] ?? u}, &${a[1] ?? 'fyrqo::Value::array(Vec::new())'})`,
            'db.run': `${b.variable}.db_run(&${a[0] ?? u}, &${a[1] ?? 'fyrqo::Value::array(Vec::new())'})`,
            'db.batch': `${b.variable}.db_batch(&${a[0] ?? u})`,
            'files.put': `${b.variable}.files_put(&${a[0] ?? u}, &${a[1] ?? u}, &${a[2] ?? u})`,
            'files.delete': `${b.variable}.files_delete(&${a[0] ?? u})`,
            'files.list': `${b.variable}.files_list(&${a[0] ?? u})`,
            'jobs.send': `${b.variable}.jobs_send(&${a[0] ?? u}, &${a[1] ?? u}, &${a[2] ?? u})`,
            'jobs.failed': `${b.variable}.jobs_failed(&${a[0] ?? u})`,
            'jobs.retry': `${b.variable}.jobs_retry(&${a[0] ?? u})`,
          }
          if (m === 'files.get') em.fail(callee.property, CONTEXT.fileBody())
          const call = Object.hasOwn(calls, m) ? calls[m] : undefined
          if (!call)
            em.fail(
              callee.property,
              CONTEXT.storage(m, store.property.name === 'jobs' ? 'jobs' : 'storage'),
            )
          return `${call}.await?`
        }
      }
    }
    // await ctx.request.json() / text() / formData()
    if (callee.type === 'MemberExpression' && !callee.computed) {
      const m = callee.property.name
      const req = unwrapTs(callee.object)
      if (req.type === 'MemberExpression' && !req.computed && req.property.name === 'request') {
        const root = unwrapTs(req.object)
        const b = root.type === 'Identifier' ? scope.get(root.name) : undefined
        if (b?.kind === 'ctx') {
          if (m === 'json') return `${b.variable}.json_value().await?`
          if (m === 'text') return `fyrqo::Value::str(${b.variable}.text().await?)`
          if (m === 'formData') return `${b.variable}.form_data().await?`
        }
      }
      // await file.text(): a file of the posted form, where it was read. Not any value: a request or a
      // stored file kept in a variable has a `text()` in TS and none here, and that stops the build.
      if (m === 'text' && formField(callee.object, scope)) {
        em.arity(arg, 0, '.text()')
        return `fyrqo::js::file_text(&${em.expr(callee.object, scope)})?`
      }
    }
  }
  return undefined
}

/** `console.log(…)`, `ctx.setHeader(name, value)` and `response.headers.set(name, value)`. */
export function givenStmt(
  em: GivenEmitter,
  e: Node,
  callee: Node,
  scope: Scope,
): string | undefined {
  const obj = unwrapTs(callee.object)
  if (obj.type === 'Identifier') {
    const b = scope.get(obj.name)
    if (!b && obj.name === 'console')
      return em.ctx.typed ? undefined : logged(em, e, scope, originIn(scope))
    if (b?.kind !== 'ctx' || callee.property.name !== 'setHeader') return undefined
    const [k, v] = em.texts(e, scope)
    return `${b.variable}.try_set_header(&${k}.to_js_string(), &${v}.to_js_string())?;`
  }
  if (callee.property.name !== 'set' || obj.type !== 'MemberExpression' || obj.computed)
    return undefined
  const root = obj.property.name === 'headers' ? unwrapTs(obj.object) : undefined
  const b = root?.type === 'Identifier' ? scope.get(root.name) : undefined
  if (b?.kind !== 'response') return undefined
  const [k, v] = em.texts(e, scope)
  return `fyrqo::bridge::set_header(&mut ${b.variable}, &${k}.to_js_string(), &${v}.to_js_string())?;`
}

/** A call of a function of a crate: `import { search } from 'rust:server'`. */
export function rustCall(
  em: GivenEmitter,
  e: Node,
  b: Extract<Binding, { kind: 'rust' }>,
  scope: Scope,
): string {
  em.ctx.uses.add(b.path)
  if (b.path.endsWith(REQUEST)) return endpointCall(em, e, b, scope)
  const args = em.texts(e, scope)
  if (b.wrapper)
    return `${em.settled(e, `fyrqo::bridge::call_export(${rustStr(functionName(b.path))}, ${b.wrapper}, &[${args.join(', ')}])`)}?`
  return `fyrqo::Value::from_serde(&${b.path}(${args.map((a) => `fyrqo::bridge::arg(&${a})?`).join(', ')}))`
}

/** A call of a function of the program beside the server: `import { total } from 'duo:lib/prices'`. */
export const programCall = (
  em: GivenEmitter,
  e: Node,
  b: Extract<Binding, { kind: 'program' }>,
  scope: Scope,
): string =>
  `${em.settled(e, `fyrqo::program::call(${b.callee}, &[${em.texts(e, scope).join(', ')}])`)}?`

/** A call of an endpoint of a crate with the request it answers: `item$request(ctx, id)`. */
export function endpointCall(
  em: GivenEmitter,
  e: Node,
  b: Extract<Binding, { kind: 'rust' }>,
  scope: Scope,
): string {
  const [first, ...rest] = e.arguments
  const holder = scope.get(first?.name)
  if (holder?.kind !== 'ctx') return em.fail(e, CONTEXT.contextFirst(e.callee.name))
  const args = em.texts({ ...e, arguments: rest }, scope)
  const call = `fyrqo::endpoint::call(${rustStr(functionName(b.path))}, ${b.wrapper}, &${holder.variable}, &[${args.join(', ')}])`
  return `${em.settled(e, call)}?`
}

/** `defer(load())`: the page streams without waiting for it. */
export function deferred(
  em: Pick<GivenEmitter, 'fn' | 'waits' | 'expr' | 'fail'>,
  e: Node,
  scope: Scope,
): string {
  const inner = e.arguments[0]
  if (!inner) em.fail(e, CONTEXT.deferValue())
  if (!em.fn.async) em.fail(e, CONTEXT.deferOutside())
  em.waits(inner)
  const body = em.expr(inner, scope)
  const kept = captures([inner], scope)
  return `{ ${kept.own} fyrqo::js::defer_value(async move { ${kept.lent}Ok::<fyrqo::Value, fyrqo::Error>(${body}) }) }`
}
