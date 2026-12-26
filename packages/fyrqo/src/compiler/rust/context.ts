/**
 * The context of a request (`ctx`) in portable code: its fields, cookies, session, named stores and headers, and the
 * work it does after the response.
 */

import { unwrapTs } from '../ast.ts'
import type { Refusal } from '../targets/rule.ts'
import type { EmitContext, FnState, Node, Receiver, Scope } from './emit.ts'
import { CTX_OPAQUE } from './members.ts'
import { lettersOf, localOf } from './names.ts'
import { receiver, rustStr } from './print.ts'
import { CONTEXT, notPortableBinding } from './rules/context.ts'

/** What this module needs of the emitter. */
export interface ContextEmitter {
  readonly ctx: Pick<EmitContext, 'bindings'>
  readonly fn: Pick<FnState, 'async'>
  fail(node: Node, refusal: Refusal): never
  texts(call: Node, scope: Scope): string[]
  arity(call: Node, max: number, name: string): void
  link(obj: Node, optional: unknown, scope: Scope, at: Node): Receiver
  /** An emitter for work that runs apart from the function. */
  task(): TaskEmitter
  /** Whether the variable `name` may get another value once the function `made` is made. */
  changesLater(name: string, made: Node): boolean
}

interface TaskEmitter {
  expr(node: Node, scope: Scope): string
  block(stmts: Node[], scope: Scope): string
  waits(node: Node | null | undefined): void
}

const U = 'fyrqo::Value::Undefined'

/** The methods of a named store the Rust build compiles, with their argument counts. */
const NAMED_STORE_METHODS = {
  kvs: new Map([
    ['get', 1],
    ['set', 3],
    ['delete', 1],
  ]),
  dbs: new Map([
    ['query', 2],
    ['run', 2],
    ['batch', 1],
  ]),
}

export function ctxName(em: Pick<ContextEmitter, 'fail'>, scope: Scope, at: Node): string {
  return ctxIn(scope) ?? em.fail(at, CONTEXT.needsContext())
}

/** The request context in scope (`ctx` in a handler), if any. */
export function ctxIn(scope: Scope): string | undefined {
  for (let s: Scope | undefined = scope; s; s = s.parent)
    for (const b of s.vars.values()) if (b.kind === 'ctx' && !b.app) return b.variable
  return undefined
}

/** `ctx.…` chains in loaders, actions and endpoints. */
export function ctxMember(em: ContextEmitter, e: Node, scope: Scope): string | undefined {
  const path: string[] = []
  let o = e
  while (o.type === 'MemberExpression' && !o.computed) {
    path.unshift(o.property.name)
    o = unwrapTs(o.object)
  }
  if (o.type !== 'Identifier') return undefined
  const b = scope.get(o.name)
  if (b?.kind !== 'ctx') return undefined
  const c = b.variable
  const [a, k] = path
  if (a === 'platform' && k === 'env' && path.length === 3) {
    const name = path[2] as string
    const kind = em.ctx.bindings?.[name]
    // Vars, secrets and names that are no binding: environment values (text, a JSON var's data, or undefined).
    if (!kind || kind === 'var' || kind === 'secret')
      return `${c}.platform.env_var(${rustStr(name)})`
    return em.fail(e, notPortableBinding(name, kind))
  }
  // Two names and no more: `ctx.locals.user.name` reads `name` of what em gives (`member` does), it was
  // the whole user.
  const field = path.length === 2 ? k : undefined
  if (a === 'params' && field)
    return `fyrqo::Value::from(${c}.param(${rustStr(field)}).map(str::to_string))`
  if (a === 'search' && field) return `${c}.search().get(${rustStr(field)})`
  if (a === 'locals' && field) return `${c}.local(${rustStr(field)})`
  if (a === 'nonce' && path.length === 1) return `${c}.nonce()`
  if (a === 'requestId' && path.length === 1) return `fyrqo::Value::str(${c}.request_id())`
  if (a === 'path' && path.length === 1) return `fyrqo::Value::str(${c}.path())`
  if (a === 'route' && path.length === 1) return `${c}.route_value()`
  if (a === 'route' && field === 'id') return `${c}.route_value().get("id")`
  if (a === 'job' && field) return `${c}.to_value().get("job").read(${rustStr(field)})?`
  if (a === 'session' && field === 'id') return `${c}.session_id()?`
  if (a === 'session' && field === 'isNew') return `${c}.session_is_new()?`
  if (a === 'request' && field === 'method') return `fyrqo::Value::str(${c}.method.as_str())`
  if (a === 'request' && field === 'url') return `fyrqo::Value::str(${c}.url.href())`
  if (a === 'db' && field === 'dialect') return `${c}.db_dialect()?`
  if (a === 'dbs' && k && path[2] === 'dialect' && path.length === 3)
    return `${c}.dbs(${rustStr(k)})?.dialect()`
  if (a === 'url' && path.length < 3)
    return k ? `${c}.url.get(${rustStr(k)})` : `${c}.url.to_value()`
  if (path.length === 1 && a) {
    if (CTX_OPAQUE.has(a)) em.fail(e, CONTEXT.readDirectly(a))
    return `${c}.to_value().get(${rustStr(a)})`
  }
  return undefined
}

/**
 * `ctx.cookies.get/set/delete(…)` and `ctx.session.get/has/set/delete/regenerate/destroy/authAge(…)`: the same
 * cookies and session (format included) on the Rust runtime.
 */
export function cookieOrSessionCall(
  em: ContextEmitter,
  e: Node,
  callee: Node,
  scope: Scope,
): string | undefined {
  const holder = unwrapTs(callee.object)
  if (holder.type !== 'MemberExpression' || holder.computed) return undefined
  const which = holder.property.name
  if (which !== 'cookies' && which !== 'session') return undefined
  const root = unwrapTs(holder.object)
  const b = root.type === 'Identifier' ? scope.get(root.name) : undefined
  if (b?.kind !== 'ctx') return undefined
  const c = b.variable
  const m = String(callee.property.name)
  const a = em.texts(e, scope)
  const u = 'fyrqo::Value::Undefined'
  const key = `&${a[0] ?? u}.to_js_string()`
  const calls: Record<string, string> = {
    'cookies.get': `${c}.cookie(${key}).map_or(${u}, fyrqo::Value::from)`,
    'cookies.set': `{ ${c}.try_set_cookie(${key}, &${a[1] ?? u}.to_js_string(), &${a[2] ?? u})?; ${u} }`,
    'cookies.delete': `{ ${c}.try_delete_cookie(${key}, &${a[1] ?? u})?; ${u} }`,
    'session.get': `${c}.session_get(${key})?`,
    'session.has': `${c}.session_has(${key})?`,
    'session.set': `${c}.session_set(${key}, &${a[1] ?? u})?`,
    'session.delete': `${c}.session_delete(${key})?`,
    'session.regenerate': `${c}.session_regenerate()?`,
    'session.destroy': `${c}.session_destroy${a[0] ? `_with(&${a[0]})` : '()'}?`,
    'session.authAge': `${c}.session_auth_age()?`,
  }
  if (which === 'session' && m === 'regenerate' && a[0]) em.fail(e, CONTEXT.regenerate())
  const call = calls[`${which}.${m}`]
  if (!call) em.fail(callee.property, CONTEXT.method(which, m))
  return call
}

/** `await ctx.kvs.<name>.get(k)`, `ctx.dbs.<name>.query(sql, params)`…: a call on a named store, or undefined. */
export function namedStoreCall(em: ContextEmitter, call: Node, scope: Scope): string | undefined {
  const callee = unwrapTs(call.callee)
  if (callee.computed) return undefined
  const store = unwrapTs(callee.object)
  if (store.type !== 'MemberExpression' || store.computed) return undefined
  const group = unwrapTs(store.object)
  if (group.type !== 'MemberExpression' || group.computed) return undefined
  const kind: unknown = group.property.name
  if (kind !== 'kvs' && kind !== 'dbs') return undefined
  const root = unwrapTs(group.object)
  const b = root.type === 'Identifier' ? scope.get(root.name) : undefined
  if (b?.kind !== 'ctx') return undefined
  const method = String(callee.property.name)
  if (kind === 'dbs' && method === 'transaction') em.fail(callee.property, CONTEXT.transaction())
  const arity = NAMED_STORE_METHODS[kind].get(method)
  if (arity === undefined) em.fail(callee.property, CONTEXT.namedStorage(kind, method))
  const a = em.texts(call, scope)
  const defaults =
    kind === 'dbs' && method !== 'batch'
      ? ['fyrqo::Value::Undefined', 'fyrqo::Value::array(Vec::new())']
      : []
  const args = Array.from(
    { length: arity },
    (_, i) => `&${a[i] ?? defaults[i] ?? 'fyrqo::Value::Undefined'}`,
  )
  return `${b.variable}.${kind}(${rustStr(store.property.name)})?.${method}(${args.join(', ')}).await?`
}

/**
 * `ctx.defer(task)`: `task` (an async arrow, or an expression such as a call) runs after the response, in a task
 * of its own (`Ctx::defer`). What it uses of the handler is cloned into it, so the handler goes on using it.
 */
export function deferCall(em: ContextEmitter, e: Node, c: string, scope: Scope): string {
  if (!em.fn.async) em.fail(e, CONTEXT.deferAsync())
  em.arity(e, 1, 'ctx.defer')
  const arg = e.arguments[0] ? unwrapTs(e.arguments[0]) : undefined
  if (!arg) return em.fail(e, CONTEXT.deferNothing())
  const fnArg = arg.type === 'ArrowFunctionExpression' || arg.type === 'FunctionExpression'
  const params: Node[] = fnArg ? arg.params : []
  if (params.length > 0) em.fail(arg, CONTEXT.deferParameters())
  const task = em.task()
  const inner = scope.child()
  task.waits(fnArg ? arg.body : arg)
  const body = fnArg
    ? arg.body.type === 'BlockStatement' || arg.body.type === 'FunctionBody'
      ? `${task.block(arg.body.body, inner)}\n#[allow(unreachable_code)] Ok(fyrqo::Value::Undefined)`
      : `Ok(${task.expr(arg.body, inner)})`
    : `Ok(${task.expr(arg, inner)})`
  // The locals the task reads, cloned in: `async move` takes them, and the handler may still need its own.
  const names = new Set<string>()
  const walk = (n: unknown): void => {
    if (Array.isArray(n)) for (const x of n) walk(x)
    else if (typeof n === 'object' && n !== null) {
      if (Reflect.get(n, 'type') === 'Identifier') {
        const name: unknown = Reflect.get(n, 'name')
        if (typeof name === 'string') names.add(name)
      }
      for (const [k, v] of Object.entries(n)) if (k !== 'parent') walk(v)
    }
  }
  walk(arg)
  const clones = [...names]
    // Only the handler's own variables: a module constant is a call, read again inside the task.
    .flatMap((name) => {
      const b = scope.get(name)
      // An expression has its value now, and a function reads the variable when it runs.
      if (b?.kind === 'value' && b.mutable && fnArg && em.changesLater(name, arg))
        em.fail(arg, CONTEXT.deferChanges(name))
      if (b?.kind === 'value') return [localOf(b.at), lettersOf(name, scope)]
      return b?.kind === 'ctx' || b?.kind === 'store' ? [b.variable] : []
    })
    .filter((r, i, all) => r !== undefined && all.indexOf(r) === i && r !== c)
    .map((r) => `let ${r} = ${r}.clone();`)
    .join(' ')
  return `{ let __task = { let ${c} = ${c}.clone(); ${clones} Box::pin(async move { ${body} }) }; ${c}.defer(__task).await; fyrqo::Value::Undefined }`
}

/** `ctx.url.searchParams.get(name)`, `url.searchParams.get(name)` and `ctx.request.headers.get(name)`. */
export function givenGet(em: ContextEmitter, e: Node, obj: Node, scope: Scope): string | undefined {
  if (obj.type !== 'MemberExpression' || obj.computed) return undefined
  // Of the request's URL, and of one in a variable: `null` when missing, which `=== null` and JSON see.
  if (obj.property.name === 'searchParams') {
    em.arity(e, 1, 'searchParams.get()')
    const u = unwrapTs(obj.object)
    const root =
      u.type === 'MemberExpression' && !u.computed && u.property.name === 'url'
        ? unwrapTs(u.object)
        : undefined
    const b = root?.type === 'Identifier' ? scope.get(root.name) : undefined
    const name = em.texts(e, scope)[0] ?? U
    return b?.kind === 'ctx'
      ? `${b.variable}.query(&${name}.to_js_string()).map_or(fyrqo::Value::Null, fyrqo::Value::from)`
      : `fyrqo::url::search_param_of(&${receiver(em.link(u, obj.optional, scope, obj).value).code}, &${name})?`
  }
  if (obj.property.name !== 'headers') return undefined
  const base = unwrapTs(obj.object)
  if (base.type !== 'MemberExpression' || base.computed || base.property.name !== 'request')
    return undefined
  const root = unwrapTs(base.object)
  const b = root.type === 'Identifier' ? scope.get(root.name) : undefined
  if (b?.kind === 'ctx')
    return `${b.variable}.header_value(&${em.texts(e, scope)[0]}.to_js_string()).unwrap_or(fyrqo::Value::Null)`
  return undefined
}
