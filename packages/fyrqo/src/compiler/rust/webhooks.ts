/**
 * `sign` and `verifyWebhook` from `fyrqo/server` in portable code (RFC 0019): the forms the Rust build accepts, and a
 * message naming what to write instead for each one it refuses. The runtime side is `fyrqo::webhooks` (and
 * `packages/fyrqo/src/server/webhooks.ts` on the TS runtime).
 *
 * - `await sign(body, secret)`, `await sign(body, secret, { id, timestamp })`: the body text.
 * - `await verifyWebhook(ctx.request, secret)`, with `{ tolerance, store }`: `store` is `ctx.kv` or `false`.
 */
import { unwrapTs } from '../ast.ts'
import type { Node, Scope } from './emit.ts'

/** What this module needs of the emitter. */
export interface WebhookEmitter {
  expr(node: Node, scope: Scope): string
  fail(node: Node, message: string): never
}

const U = 'fyrqo::Value::Undefined'
const VERIFY =
  'Portable `verifyWebhook` takes `ctx.request`, the secret (or a list of them) and an object literal of `tolerance` and `store` (`ctx.kv` or `false`).'

/** The Rust name of `node` when it is `<ctx>.<field>`, the handler's context. */
function ctxField(node: Node, field: string, scope: Scope): string | undefined {
  const e = unwrapTs(node)
  if (e.type !== 'MemberExpression' || e.computed || e.property.name !== field) return undefined
  const root = unwrapTs(e.object)
  const b = root.type === 'Identifier' ? scope.get(root.name) : undefined
  return b?.kind === 'ctx' ? b.rust : undefined
}

/** `{ tolerance, store }`: the tolerance as a value, and the store's Rust name. */
function verifyOptions(em: WebhookEmitter, node: Node | undefined, scope: Scope): [string, string] {
  let tolerance = U
  let store = 'fyrqo::webhooks::Store::Memory'
  if (!node) return [tolerance, store]
  const o = unwrapTs(node)
  if (o.type !== 'ObjectExpression') em.fail(o, `${VERIFY} Write the options in the call.`)
  const properties: Node[] = o.properties
  for (const p of properties) {
    if (p.type === 'SpreadElement' || p.computed || p.kind !== 'init' || p.method)
      em.fail(p, VERIFY)
    const key: string = p.key.type === 'Identifier' ? p.key.name : String(p.key.value)
    const value = unwrapTs(p.value)
    if (key === 'tolerance') tolerance = em.expr(value, scope)
    else if (key === 'store') {
      if (value.type === 'Literal' && value.value === false) store = 'fyrqo::webhooks::Store::Off'
      else if (ctxField(value, 'kv', scope)) store = 'fyrqo::webhooks::Store::Kv'
      else
        em.fail(
          value,
          "A portable `store` is `ctx.kv` or `false`: a store of the app's own is TS-only (`portable: false`), or a `rust:` function.",
        )
    } else em.fail(p, `\`${key}\` is not a \`verifyWebhook\` option. ${VERIFY}`)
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
  if (args.some((a) => a.type === 'SpreadElement'))
    em.fail(call, `\`${name}(...args)\` is not portable.`)
  if (args.length > 3) em.fail(args[3] ?? call, `\`${name}\` takes three arguments at most.`)
  const [first, secret, options] = args
  if (!first || !secret)
    return em.fail(
      call,
      `\`${name}\` needs a ${name === 'sign' ? 'body' : 'request'} and a secret.`,
    )
  if (name === 'sign')
    return `fyrqo::webhooks::sign_value(&${em.expr(first, scope)}, &${em.expr(secret, scope)}, &${options ? em.expr(options, scope) : U})?`
  const ctx = ctxField(first, 'request', scope)
  if (!ctx) return em.fail(first, VERIFY)
  const [tolerance, store] = verifyOptions(em, options, scope)
  return `fyrqo::webhooks::verify_value(&${ctx}, &${em.expr(secret, scope)}, &${tolerance}, ${store}).await?`
}
