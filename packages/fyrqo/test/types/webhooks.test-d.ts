// Type tests of webhooks (Standard Webhooks, RFC 0019, RFC 0020): `sign` and `verifyWebhook` of `fyrqo/server`,
// `WebhookSpec` of `fyrqo/openapi`, `ApiWebhooks` of `fyrqo/client`. Type-checked by `bun run typecheck`, never run.
import { expectTypeOf } from 'bun:test'
import type { ApiWebhooks } from 'fyrqo/client'
import { type SchemaSource, s, type WebhookSpec } from 'fyrqo/openapi'
import {
  type KvStore,
  type SignOptions,
  sign,
  type VerifyWebhookOptions,
  verifyWebhook,
  type WebhookEvent,
  type WebhookHeaders,
} from 'fyrqo/server'

// sign: the three Standard Webhooks headers to send with the exact body, usable as a request's headers.
expectTypeOf(sign('{"a":1}', 'whsec_c2VjcmV0')).toEqualTypeOf<Promise<WebhookHeaders>>()
expectTypeOf<WebhookHeaders>().toEqualTypeOf<{
  'webhook-id': string
  'webhook-timestamp': string
  'webhook-signature': string
}>()
expectTypeOf<WebhookHeaders>().toExtend<HeadersInit>()
expectTypeOf(sign).parameter(0).toEqualTypeOf<string | Uint8Array>()
expectTypeOf(
  sign(new Uint8Array(2), 'whsec_c2VjcmV0', { id: 'msg_1', timestamp: 1 }),
).resolves.toHaveProperty('webhook-signature')
expectTypeOf<SignOptions>().toEqualTypeOf<{ id?: string; timestamp?: number }>()
// @ts-expect-error a secret is a string (`whsec_` and base64)
sign('{}', new Uint8Array(32))
// @ts-expect-error a body is a string or bytes, the exact one sent
sign({ a: 1 }, 'whsec_c2VjcmV0')
// @ts-expect-error a timestamp is Unix seconds, a number
sign('{}', 'whsec_c2VjcmV0', { timestamp: new Date() })

// verifyWebhook: one secret, or several while rotating; the payload typed by the caller.
declare const request: Request
expectTypeOf(verifyWebhook(request, 'whsec_c2VjcmV0')).toEqualTypeOf<Promise<WebhookEvent>>()
expectTypeOf(verifyWebhook(request, ['whsec_bmV3', 'whsec_b2xk'])).toEqualTypeOf<
  Promise<WebhookEvent<unknown>>
>()
const rotating: readonly string[] = ['whsec_bmV3']
expectTypeOf(verifyWebhook<{ orderId: string }>(request, rotating)).toEqualTypeOf<
  Promise<WebhookEvent<{ orderId: string }>>
>()
expectTypeOf(verifyWebhook).parameter(1).toEqualTypeOf<string | readonly string[]>()
// @ts-expect-error a secret is a string
verifyWebhook(request, 42)
// @ts-expect-error each secret of a rotation is a string
verifyWebhook(request, ['whsec_bmV3', 1])
// @ts-expect-error it reads a Request, not a body
verifyWebhook('{}', 'whsec_c2VjcmV0')

// The event: id (to process a message once), Unix seconds, the body as received and as JSON.
expectTypeOf<WebhookEvent<{ n: number }>>().toEqualTypeOf<{
  id: string
  timestamp: number
  body: string
  payload: { n: number }
}>()
expectTypeOf<WebhookEvent['payload']>().toBeUnknown()

// Options: a tolerance in seconds, and where deliveries are remembered against replays (or `false`).
expectTypeOf<VerifyWebhookOptions>().toEqualTypeOf<{
  tolerance?: number
  store?: KvStore | false
}>()
declare const kv: KvStore
expectTypeOf(
  verifyWebhook(request, 'whsec_c2VjcmV0', { store: kv, tolerance: 60 }),
).resolves.toHaveProperty('payload')
// @ts-expect-error the replay store is a KvStore or false
verifyWebhook(request, 'whsec_c2VjcmV0', { store: true })

// The document's outgoing webhooks (api.webhooks): a payload schema per event name.
expectTypeOf<WebhookSpec['payload']>().toEqualTypeOf<SchemaSource>()
expectTypeOf({
  payload: s.object({ orderId: s.string() }),
  summary: 'Paid',
}).toExtend<WebhookSpec>()
expectTypeOf<WebhookSpec>().toHaveProperty('operationId').toEqualTypeOf<string | undefined>()
// @ts-expect-error a webhook names its payload's schema
export const noPayload: WebhookSpec = { summary: 'Paid' }
// The payloads by event name, filled in by `fyrqo sync` from api.webhooks (none here).
expectTypeOf<keyof ApiWebhooks>().toBeNever()
