/**
 * Idempotency keys (RFC 0018, draft-ietf-httpapi-idempotency-key-header): a request that repeats an
 * `Idempotency-Key` gets the first answer again instead of running twice. Stored in `ctx.kv`; the Rust runtime
 * stores and answers the same (crates/fyrqo/src/idempotency.rs).
 */
import { IDEMPOTENCY_TTL } from '#config/defaults'
import type { KvStore } from '#data'

/** `export const idempotent` in an endpoint or a page with an action. */
export interface Idempotent {
  /** Seconds a first answer is kept for repeats. */
  ttl?: number
}

/** What `ctx.kv` holds for a key: the request's fingerprint, and the answer once there is one. */
interface Stored {
  f: string
  s?: number
  h?: [string, string][]
  b?: string
}

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/** The key of an `Idempotency-Key` header (a structured-field string, or bare), or `null` if malformed. */
export function idempotencyKey(header: string): string | null {
  const key = /^"(.*)"$/.exec(header.trim())?.[1] ?? header.trim()
  return key.length > 0 && key.length <= 255 && /^[\x21\x23-\x5b\x5d-\x7e]+$/.test(key) ? key : null
}

const hex = (b: ArrayBuffer): string =>
  [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')

/** Base64url without padding: the stored body, the same on both runtimes. */
const base64url = (b: Uint8Array): string => {
  let s = ''
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000))
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const unbase64url = (s: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

const plain = (status: number, text: string): Response =>
  new Response(text, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  })

/**
 * Runs `run` once per key in `scope`: a repeat with the same request gets the stored answer, one while the first
 * still runs a 409, a key reused for another request a 422. Without a key, or for a safe method, just `run`.
 */
export async function idempotently(
  request: Request,
  kv: KvStore,
  scope: string,
  options: Idempotent,
  run: () => Promise<Response>,
): Promise<Response> {
  const header = request.headers.get('idempotency-key')
  if (header === null || !UNSAFE.has(request.method)) return run()
  const key = idempotencyKey(header)
  if (key === null) return plain(400, 'Malformed Idempotency-Key')
  const body = await request.clone().arrayBuffer()
  const head = new TextEncoder().encode(`${request.method} ${new URL(request.url).pathname}\n`)
  const all = new Uint8Array(head.length + body.byteLength)
  all.set(head)
  all.set(new Uint8Array(body), head.length)
  const f = hex(await crypto.subtle.digest('SHA-256', all))
  const id = `fyrqo:idem:${scope}:${key}`
  const ttl = options.ttl ?? IDEMPOTENCY_TTL
  const seen = await kv.get<Stored>(id)
  if (seen) {
    if (seen.f !== f) return plain(422, 'Idempotency-Key reused for a different request')
    if (seen.s === undefined)
      return plain(409, 'A request with this Idempotency-Key is in progress')
    return new Response(seen.s === 204 || seen.s === 304 ? null : unbase64url(seen.b ?? ''), {
      status: seen.s,
      headers: seen.h ?? [],
    })
  }
  await kv.set(id, { f } satisfies Stored, { ttl })
  let response: Response
  try {
    response = await run()
  } catch (e) {
    await kv.delete(id)
    throw e
  }
  // A server error may pass: the client can try again with the same key.
  if (response.status >= 500) {
    await kv.delete(id)
    return response
  }
  const bytes = new Uint8Array(await response.arrayBuffer())
  // A session cookie is the first caller's, never replayed.
  const h = [...response.headers].filter(([k]) => k !== 'set-cookie')
  await kv.set(id, { f, s: response.status, h, b: base64url(bytes) } satisfies Stored, { ttl })
  return new Response(response.status === 204 || response.status === 304 ? null : bytes, response)
}
