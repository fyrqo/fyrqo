/**
 * The bindings of Cloudflare in portable code (RFC 0003 §7): calls on `ctx.platform.env.NAME`, and what a stored file
 * gives. The runtime side is `fyrqo::platform`.
 */

import { unwrapTs } from '../ast.ts'
import type { Refusal } from '../targets/rule.ts'
import type { EmitContext, Node, Scope } from './emit.ts'
import { knownOf } from './known.ts'
import { unwrapChain } from './members.ts'
import { rustStr } from './print.ts'
import { CONTEXT, notPortableBinding } from './rules/context.ts'

/** What this module needs of the emitter. */
export interface BindingEmitter {
  readonly ctx: Pick<EmitContext, 'bindings'>
  fail(node: Node, refusal: Refusal): never
  texts(call: Node, scope: Scope): string[]
}

const U = 'fyrqo::Value::Undefined'

/** `ctx.platform.env.NAME` → the ctx's Rust name and the binding name. */
export function envBinding(
  node: Node,
  scope: Scope,
): { c: string; name: string; at: Node } | undefined {
  const e = unwrapChain(node)
  if (e.type !== 'MemberExpression' || e.computed) return undefined
  const env = unwrapTs(e.object)
  if (env.type !== 'MemberExpression' || env.computed || env.property.name !== 'env')
    return undefined
  const platform = unwrapTs(env.object)
  if (platform.type !== 'MemberExpression' || platform.computed) return undefined
  if (platform.property.name !== 'platform') return undefined
  const root = unwrapTs(platform.object)
  const b = root.type === 'Identifier' ? scope.get(root.name) : undefined
  if (b?.kind !== 'ctx') return undefined
  return { c: b.variable, name: e.property.name as string, at: e }
}

/** The Rust of an argument that has to be a string. */
const str = (v: string | undefined): string => `&${v ?? U}.to_js_string()`

/** `(await X.get(k))?.text()` and `.json()`: X is `ctx.files` or an R2 binding. */
function storedText(
  em: BindingEmitter,
  callee: Node,
  m: 'text' | 'json',
  scope: Scope,
): string | undefined {
  const inner = unwrapChain(callee.object)
  if (inner.type === 'AwaitExpression') {
    const get = unwrapChain(inner.argument)
    const g = get.type === 'CallExpression' ? unwrapChain(get.callee) : undefined
    if (g?.type === 'MemberExpression' && !g.computed && g.property.name === 'get') {
      const key = em.texts(get, scope)[0]
      let read: string | undefined
      const store = unwrapTs(g.object)
      const root = store.type === 'MemberExpression' ? unwrapTs(store.object) : undefined
      const b = root?.type === 'Identifier' ? scope.get(root.name) : undefined
      if (store.type === 'MemberExpression' && store.property.name === 'files' && b?.kind === 'ctx')
        read = `${b.variable}.files_text(&${key ?? U}).await?`
      const env = envBinding(g.object, scope)
      if (env) {
        const kind = bindingKind(em, env)
        if (kind !== 'r2') em.fail(env.at, notPortableBinding(env.name, kind))
        read = `${env.c}.binding_r2(${rustStr(env.name)})?.get_text(${str(key)}).await?`
      }
      if (read) {
        const found = m === 'text' ? 'fyrqo::Value::str(t)' : 'fyrqo::js::json_parse(&t)?'
        const missing = callee.optional
          ? U
          : `Err::<fyrqo::Value, fyrqo::Error>(fyrqo::other("Cannot read properties of null (reading '${m}')"))?`
        return `match ${read} { Some(t) => ${found}, None => ${missing} }`
      }
    }
  }
  return undefined
}

/** D1: `X.prepare(sql).bind(...).all()`, `first()` and `run()`. */
function d1Rows(
  em: BindingEmitter,
  call: Node,
  m: 'all' | 'first' | 'run',
  scope: Scope,
): string | undefined {
  const callee = unwrapChain(call.callee)
  let o = unwrapChain(callee.object)
  let params: string[] = []
  if (o.type === 'CallExpression') {
    const bind = unwrapTs(o.callee)
    if (bind.type === 'MemberExpression' && !bind.computed && bind.property.name === 'bind') {
      params = em.texts(o, scope)
      o = unwrapTs(bind.object)
    }
  }
  if (o.type === 'CallExpression') {
    const prepare = unwrapTs(o.callee)
    if (
      prepare.type === 'MemberExpression' &&
      !prepare.computed &&
      prepare.property.name === 'prepare'
    ) {
      const env = envBinding(prepare.object, scope)
      if (env) {
        const kind = bindingKind(em, env)
        if (kind !== 'd1') em.fail(env.at, notPortableBinding(env.name, kind))
        if (m === 'first' && call.arguments.length) em.fail(call, CONTEXT.firstColumn())
        const sql = em.texts(o, scope)[0]
        return `${env.c}.binding_d1(${rustStr(env.name)})?.${m}(${str(sql)}, &vec![${params.join(', ')}]).await?`
      }
    }
  }
  return undefined
}

/**
 * `await` of a binding call (RFC 0003 §7): KV, D1, R2 and queue calls on
 * `ctx.platform.env.NAME`, and `(await ctx.files.get(k))?.text()`. Other bindings are errors.
 */
export function bindingCall(em: BindingEmitter, node: Node, scope: Scope): string | undefined {
  const call = unwrapChain(node)
  if (call.type !== 'CallExpression') return undefined
  const callee = unwrapChain(call.callee)
  if (callee.type !== 'MemberExpression' || callee.computed) return undefined
  const m = callee.property.name as string
  const stored = m === 'text' || m === 'json' ? storedText(em, callee, m, scope) : undefined
  const rows = m === 'all' || m === 'first' || m === 'run' ? d1Rows(em, call, m, scope) : undefined
  if (stored ?? rows) return stored ?? rows
  const env = envBinding(callee.object, scope)
  if (!env) return undefined
  const kind = bindingKind(em, env)
  const a = em.texts(call, scope)
  const b = (rust: string): string => `${env.c}.${rust}(${rustStr(env.name)})?`
  const unit = (rust: string): string => `{ ${rust}.await?; ${U} }`
  if (kind === 'kv') {
    if (m === 'get') {
      const type = call.arguments[1] ? unwrapTs(call.arguments[1]) : undefined
      const t =
        type?.type === 'Literal'
          ? type.value
          : type?.type === 'ObjectExpression'
            ? type.properties.find((p: Node) => p.key?.name === 'type')?.value?.value
            : undefined
      if (type && t !== 'json' && t !== 'text') em.fail(type, CONTEXT.kvType())
      const key: Node | undefined = call.arguments[0]
      if (key && knownOf(key, scope) === 'list') em.fail(key, CONTEXT.kvKeys())
      const found = t === 'json' ? 'fyrqo::js::json_parse(&t)?' : 'fyrqo::Value::str(t)'
      return `match ${b('binding_kv')}.get(${str(a[0])}).await? { Some(t) => ${found}, None => fyrqo::Value::Null }`
    }
    if (m === 'put') {
      passedOn(em, call.arguments[2], 'expirationTtl')
      const ttl = a[2]
        ? `match fyrqo::js::passed_on(&${a[2]}, "expirationTtl")? { fyrqo::Value::Number(n) => Some(n), _ => None }`
        : 'None'
      return unit(`${b('binding_kv')}.put(${str(a[0])}, ${str(a[1])}, ${ttl})`)
    }
    if (m === 'delete') return unit(`${b('binding_kv')}.delete(${str(a[0])})`)
  }
  if (kind === 'r2') {
    if (m === 'put') {
      passedOn(em, passedOn(em, call.arguments[2], 'httpMetadata'), 'contentType')
      const type = a[2]
        ? `match fyrqo::js::passed_on(&fyrqo::js::passed_on(&${a[2]}, "httpMetadata")?, "contentType")? { fyrqo::Value::Undefined | fyrqo::Value::Null => None, t => Some(t.to_js_string()) }.as_deref()`
        : 'None'
      return `${b('binding_r2')}.put(${str(a[0])}, ${str(a[1])}, ${type}).await?.unwrap_or(fyrqo::Value::Null)`
    }
    if (m === 'delete') return unit(`${b('binding_r2')}.delete(${str(a[0])})`)
    if (m === 'head')
      return `${b('binding_r2')}.head(${str(a[0])}).await?.unwrap_or(fyrqo::Value::Null)`
    if (m === 'get') em.fail(callee.property, CONTEXT.r2Body(env.name))
  }
  if (kind === 'queue') {
    if (m === 'send') return unit(`${b('binding_queue')}.send(&${a[0] ?? U})`)
    if (m === 'sendBatch')
      return unit(
        `${b('binding_queue')}.send_batch(&${a[0] ?? U}.items().iter().map(|m| m.get("body")).collect::<Vec<_>>())`,
      )
  }
  if (kind === 'kv' || kind === 'r2' || kind === 'queue' || kind === 'd1')
    em.fail(callee.property, CONTEXT.bindingMethod(env.name, m, kind))
  return em.fail(env.at, notPortableBinding(env.name, kind))
}

/**
 * The option of a binding's call that the Rust Worker passes on. Another one stops the build here where the options are
 * written in the call, and throws when the code runs where they come from elsewhere (`js::passed_on`).
 */
export function passedOn(
  em: BindingEmitter,
  options: Node | undefined,
  known: string,
): Node | undefined {
  const e = options && unwrapTs(options)
  if (e?.type !== 'ObjectExpression') return undefined
  const written: Node[] = e.properties
  const name = (p: Node): unknown => p.key?.name ?? p.key?.value
  const other = written.find((p) => name(p) !== known)
  if (other) em.fail(other, CONTEXT.bindingOptions(known))
  return written[0]?.value
}

export function bindingKind(em: BindingEmitter, env: { name: string; at: Node }): string {
  const kind = em.ctx.bindings?.[env.name]
  if (!kind) em.fail(env.at, CONTEXT.unknownBinding(env.name))
  if (kind === 'package') em.fail(env.at, CONTEXT.packageBinding(env.name))
  return kind
}
