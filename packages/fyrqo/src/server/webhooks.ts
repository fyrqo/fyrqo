/**
 * Webhooks that follow the Standard Webhooks specification (https://www.standardwebhooks.com, RFC 0019): `sign()`
 * signs a delivery for sending, `verifyWebhook()` checks one received. The signature is `v1,` and the base64
 * HMAC-SHA256 of `id.timestamp.body`, keyed with the secret's bytes (`whsec_` and base64). The Rust runtime signs
 * and checks the same (crates/fyrqo/src/webhooks.rs); crates/fyrqo/tests/fixtures/webhooks.json holds the vectors
 * both test.
 */
import { WEBHOOK_ID_PREFIX, WEBHOOK_REPLAY_MAX_ENTRIES, WEBHOOK_TOLERANCE } from '#config/defaults'
import { base64url, randomHex, sameSecret, unbase64url } from '#config/text'
import type { KvStore } from '#data'
import { HttpError } from './handler.ts'

/** The headers of a signed delivery, to send with its body (a type, so it is a `HeadersInit` as is). */
export type WebhookHeaders = {
  'webhook-id': string
  'webhook-timestamp': string
  'webhook-signature': string
}

/** `sign()`'s options. */
export interface SignOptions {
  /** The delivery's id. Default: `msg_` and 128 random bits. A retry of the same message keeps its id. */
  id?: string
  /** Unix seconds. Default: now. */
  timestamp?: number
}

/** `verifyWebhook()`'s options. */
export interface VerifyWebhookOptions {
  /** Seconds the timestamp may be from now, either way. Default: 300. */
  tolerance?: number
  /**
   * Where deliveries are remembered against replays: `ctx.kv` (shared by every instance) or any `KvStore`; `false`
   * for no check. Default: this process's memory, bounded.
   */
  store?: KvStore | false
}

/** A delivery that passed: its id (the key to process a message once), timestamp, body and parsed payload. */
export interface WebhookEvent<T = unknown> {
  id: string
  /** Unix seconds. */
  timestamp: number
  /** The body as received. */
  body: string
  /** The body as JSON. */
  payload: T
}

/** Standard base64 (with `+`, `/` and padding), strictly: what the spec's secrets and signatures are written in. */
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

const base64 = (bytes: Uint8Array): string => {
  const s = base64url(bytes).replaceAll('-', '+').replaceAll('_', '/')
  return s + '='.repeat((4 - (s.length % 4)) % 4)
}

/** The key bytes of a `whsec_…` secret (the prefix is optional). Not base64, or empty: the app's mistake, a throw. */
function secretKey(secret: string): Uint8Array<ArrayBuffer> {
  const text = secret.startsWith('whsec_') ? secret.slice(6) : secret
  const key = text.length > 0 && BASE64.test(text) ? unbase64url(text) : null
  if (!key || key.length === 0)
    throw new TypeError('[fyrqo] webhook secret: expected `whsec_` and base64 key bytes')
  return key
}

/** `v1,` and the base64 HMAC-SHA256 of `id.timestamp.body` under `key`. */
async function signature(
  key: Uint8Array<ArrayBuffer>,
  id: string,
  timestamp: number,
  body: Uint8Array,
): Promise<string> {
  const head = new TextEncoder().encode(`${id}.${timestamp}.`)
  const data = new Uint8Array(head.length + body.length)
  data.set(head)
  data.set(body, head.length)
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ])
  return `v1,${base64(new Uint8Array(await crypto.subtle.sign('HMAC', k, data)))}`
}

const bytesOf = (payload: string | Uint8Array): Uint8Array =>
  typeof payload === 'string' ? new TextEncoder().encode(payload) : payload

/**
 * Signs a webhook delivery (Standard Webhooks): the `webhook-id`, `webhook-timestamp` and `webhook-signature`
 * headers to send with `payload`, the exact body. `secret` is `whsec_` and the base64 key.
 */
export async function sign(
  payload: string | Uint8Array,
  secret: string,
  options: SignOptions = {},
): Promise<WebhookHeaders> {
  const key = secretKey(secret)
  const id = options.id ?? `${WEBHOOK_ID_PREFIX}${randomHex(16)}`
  const timestamp = Math.floor(options.timestamp ?? Date.now() / 1000)
  return {
    'webhook-id': id,
    'webhook-timestamp': String(timestamp),
    'webhook-signature': await signature(key, id, timestamp, bytesOf(payload)),
  }
}

/** What `checkWebhook` reads of a request: its three headers (`null` when absent). */
export interface WebhookInput {
  id: string | null
  timestamp: string | null
  signature: string | null
}

/**
 * Checks a delivery's headers and body against `secrets` at `now` (unix seconds): a 400 for missing or malformed
 * headers, a 401 for a timestamp outside `tolerance` or no matching signature. The replay check is the caller's.
 */
export async function checkWebhook(
  input: WebhookInput,
  body: Uint8Array,
  secrets: string | readonly string[],
  tolerance: number,
  now: number,
): Promise<{ id: string; timestamp: number }> {
  const keys = (typeof secrets === 'string' ? [secrets] : secrets).map(secretKey)
  if (keys.length === 0) throw new TypeError('[fyrqo] verifyWebhook: no secret')
  const { id, timestamp: ts, signature: header } = input
  if (!id || !ts || !header) throw new HttpError(400, 'Missing webhook headers')
  // Twelve digits at most: the same number on both runtimes (a JS number holds it exactly, an i64 too).
  if (!/^\d{1,12}$/.test(ts)) throw new HttpError(400, 'Malformed webhook-timestamp')
  const timestamp = Number(ts)
  if (now - timestamp > tolerance || timestamp - now > tolerance)
    throw new HttpError(401, 'Webhook timestamp outside the tolerance')
  // Space-separated entries; another scheme's (`v1a`, `v2a`) or a malformed one is no match.
  const given = header.split(' ').filter((s) => s.startsWith('v1,'))
  let ok = false
  for (const key of keys) {
    const expected = await signature(key, id, timestamp, body)
    // Every entry is compared, in time that depends only on lengths.
    for (const g of given) ok = sameSecret(g, expected) || ok
  }
  if (!ok) throw new HttpError(401, 'No matching webhook signature')
  return { id, timestamp }
}

/** Deliveries seen, when no store is given: key → expiry (ms), oldest first. */
const seen = new Map<string, number>()

/** Records `key` until `expires` in this process; `false` when it is already there. */
function seenInMemory(key: string, expires: number, now: number): boolean {
  const at = seen.get(key)
  if (at !== undefined && at > now) return false
  seen.delete(key)
  for (const [k, e] of seen) {
    if (seen.size < WEBHOOK_REPLAY_MAX_ENTRIES && e > now) break
    seen.delete(k)
  }
  seen.set(key, expires)
  return true
}

/**
 * Remembers a delivery for as long as its timestamp passes the window, throwing a 409 when it was seen. A delivery is
 * its id and timestamp: the signature covers both, so a copy can't change either, while a sender's retry of the same
 * message is signed anew with a later timestamp and passes.
 */
export async function rememberWebhook(
  delivery: { id: string; timestamp: number },
  store: KvStore | false | undefined,
  tolerance: number,
  now: number,
): Promise<void> {
  if (store === false) return
  const key = `fyrqo:webhook:${delivery.id}:${delivery.timestamp}`
  const ttl = Math.max(1, delivery.timestamp + tolerance - now + 1)
  if (!store) {
    if (!seenInMemory(key, (now + ttl) * 1000, now * 1000))
      throw new HttpError(409, 'Webhook already received')
    return
  }
  // A store has no insert-if-absent: two copies at the same instant may both pass. A sender's copies are far apart.
  if ((await store.get(key)) !== null) throw new HttpError(409, 'Webhook already received')
  await store.set(key, 1, { ttl })
}

/**
 * Verifies a webhook delivery (Standard Webhooks) and gives its payload. `secret`: one, or several while rotating
 * (any may match). Throws an `HttpError`: 400 for missing or malformed headers or a body that isn't JSON, 401 for a
 * timestamp outside the tolerance or no matching signature, 409 for a delivery already received. In order: headers,
 * timestamp, signature, body, replay.
 */
export async function verifyWebhook<T = unknown>(
  request: Request,
  secret: string | readonly string[],
  options: VerifyWebhookOptions = {},
): Promise<WebhookEvent<T>> {
  const tolerance = options.tolerance ?? WEBHOOK_TOLERANCE
  const h = request.headers
  // A copy is read, so the handler can still read the request.
  const bytes = new Uint8Array(await request.clone().arrayBuffer())
  const now = Math.floor(Date.now() / 1000)
  const input = {
    id: h.get('webhook-id'),
    timestamp: h.get('webhook-timestamp'),
    signature: h.get('webhook-signature'),
  }
  const delivery = await checkWebhook(input, bytes, secret, tolerance, now)
  const body = new TextDecoder().decode(bytes)
  let payload: T
  try {
    payload = JSON.parse(body)
  } catch {
    throw new HttpError(400, 'Webhook payload is not JSON')
  }
  // Remembered last: a delivery refused for its body isn't one received.
  await rememberWebhook(delivery, options.store, tolerance, now)
  return { ...delivery, body, payload }
}
