/**
 * `sign` and `verifyWebhook` from `fyrqo/server` in portable code (RFC 0019): the forms the Rust build accepts, and a
 * message naming what to write instead for each one it refuses. The runtime side is `fyrqo::webhooks` (and
 * `packages/fyrqo/src/server/webhooks.ts` on the TS runtime).
 *
 * - `await sign(body, secret)`, `await sign(body, secret, { id, timestamp })`: the body text.
 * - `await verifyWebhook(ctx.request, secret)`, with `{ tolerance, store }`: `store` is `ctx.kv` or `false`.
 */

import { unwrapTs } from '../ast.ts'
import type { Refusal } from '../targets/rule.ts'
import type { Node, Scope } from './emit.ts'
import { CONTEXT } from './rules/context.ts'

/** What this module needs of the emitter. */
export interface WebhookEmitter {
  expr(node: Node, scope: Scope): string
  fail(node: Node, refusal: Refusal): never
}

const U = 'fyrqo::Value::Undefined'
/** The Rust name of `node` when it is `<ctx>.<field>`, the handler's context. */
function ctxField(node: Node, field: string, scope: Scope): string | undefined {
  const e = unwrapTs(node)
  if (e.type !== 'MemberExpression' || e.computed || e.property.name !== field) return undefined
  const root = unwrapTs(e.object)
  const b = root.type === 'Identifier' ? scope.get(root.name) : undefined
  return b?.kind === 'ctx' ? b.variable : undefined
}

/** `{ tolerance, store }`: the tolerance as a value, and the store's Rust name. */
function verifyOptions(em: WebhookEmitter, node: Node | undefined, scope: Scope): [string, string] {
  let tolerance = U
  let store = 'fyrqo::webhooks::Store::Memory'
  if (!node) return [tolerance, store]
  const o = unwrapTs(node)
  if (o.type !== 'ObjectExpression') em.fail(o, CONTEXT.webhookOptions())
  const properties: Node[] = o.properties
  for (const p of properties) {
    if (p.type === 'SpreadElement' || p.computed || p.kind !== 'init' || p.method)
      em.fail(p, CONTEXT.webhook())
    const key: string = p.key.type === 'Identifier' ? p.key.name : String(p.key.value)
    const value = unwrapTs(p.value)
    if (key === 'tolerance') tolerance = em.expr(value, scope)
    else if (key === 'store') {
      if (value.type === 'Literal' && value.value === false) store = 'fyrqo::webhooks::Store::Off'
      else if (ctxField(value, 'kv', scope)) store = 'fyrqo::webhooks::Store::Kv'
      else em.fail(value, CONTEXT.webhookStore())
    } else em.fail(p, CONTEXT.webhookOption(key))
  }
  return [tolerance, store]
}

/** `await sign(…)` or `await verifyWebhook(…)`. */
export function webhookCall(
  em: WebhookEmitter,
  name: 'sign' | 'verifyWebhook',
  call: Node,
  scope: Scope,
): string {
  const args: Node[] = call.arguments
  if (args.some((a) => a.type === 'SpreadElement')) em.fail(call, CONTEXT.webhookSpread(name))
  if (args.length > 3) em.fail(args[3] ?? call, CONTEXT.webhookMore(name))
  const [first, secret, options] = args
  if (!first || !secret)
    return em.fail(call, CONTEXT.webhookLess(name, name === 'sign' ? 'body' : 'request'))
  if (name === 'sign')
    return `fyrqo::webhooks::sign_value(&${em.expr(first, scope)}, &${em.expr(secret, scope)}, &${options ? em.expr(options, scope) : U})?`
  const ctx = ctxField(first, 'request', scope)
  if (!ctx) return em.fail(first, CONTEXT.webhook())
  const [tolerance, store] = verifyOptions(em, options, scope)
  return `fyrqo::webhooks::verify_value(&${ctx}, &${em.expr(secret, scope)}, &${tolerance}, ${store}).await?`
}
