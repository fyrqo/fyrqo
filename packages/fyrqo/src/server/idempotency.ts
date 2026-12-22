/**
 * Idempotency keys (RFC 0018, draft-ietf-httpapi-idempotency-key-header): a request that repeats an
 * `Idempotency-Key` gets the first answer again instead of running twice. Stored in `ctx.kv`; the Rust runtime
 * stores and answers the same (crates/fyrqo/src/idempotency.rs).
 */
import { IDEMPOTENCY_PENDING_TTL, IDEMPOTENCY_TTL } from '#config/defaults'
import { base64url, toHex, unbase64url } from '#config/text'
import type { KvStore } from '#data'
import type { EndpointModule, RequestContext } from '#router'
import type { ApiOptions } from '#spec'
import { cookieNamed } from './cookies.ts'
import { HttpError } from './responses.ts'

type Idempotent = NonNullable<EndpointModule['idempotent']>
type Replay = (
  ctx: RequestContext,
  scope: string,
  options: Idempotent,
  run: () => Promise<Response>,
) => Promise<Response>

/** What `ctx.kv` holds for a key: the request's fingerprint, and the answer once there is one. */
interface Stored {
  f: string
  s?: number
  stream?: boolean
  error?: string
  h?: [string, string][]
  b?: string
}

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/** The key of an `Idempotency-Key` header (a structured-field string, or bare), or `null` if malformed. */
export function idempotencyKey(header: string): string | null {
  const key = /^"(.*)"$/.exec(header.trim())?.[1] ?? header.trim()
  return key.length > 0 && key.length <= 255 && /^[\x21\x23-\x5b\x5d-\x7e]+$/.test(key) ? key : null
}

const plain = (status: number, text: string): Response =>
  new Response(text, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  })

const conflict = (changed: boolean) =>
  changed
    ? plain(422, 'Idempotency-Key reused for a different request')
    : plain(409, 'A request with this Idempotency-Key is in progress')

const empty = (status: number) => status === 204 || status === 205 || status === 304

/** Identity-bearing fields and the representation, in the same order on each runtime. */
function identity(api?: ApiOptions) {
  const headers = new Set(['authorization', 'content-type', 'accept'])
  const cookies = new Set<string>()
  if (api?.version) headers.add(api.version.header.toLowerCase())
  for (const scheme of Object.values(api?.security ?? {})) {
    if (!scheme.name) continue
    if (scheme.in === 'header') headers.add(scheme.name.toLowerCase())
    if (scheme.in === 'cookie') cookies.add(scheme.name)
  }
  const fields = [...headers].sort()
  const credentials = [...cookies].sort()
  return (ctx: RequestContext, scope: string) => {
    const { request, url } = ctx
    const values = [
      scope,
      request.method,
      url.host,
      url.pathname + url.search,
      ctx.tls.peer?.fingerprint256 ?? '',
    ]
    for (const name of fields) values.push(`h${name}`, request.headers.get(name) ?? '')
    for (const name of credentials)
      values.push(`c${name}`, cookieNamed(request.headers.get('cookie'), name) ?? '')
    return new TextEncoder().encode(`${JSON.stringify(values)}\n`)
  }
}

/** Reserve a key on this handler before the first asynchronous KV lookup, even for an external driver. */
export function idempotencyCode(api?: ApiOptions, defaultTtl = IDEMPOTENCY_TTL): Replay {
  const active = new Map<string, string>()
  const identify = identity(api)
  return async (ctx, scope, options, run) => {
    const { request } = ctx
    const header = request.headers.get('idempotency-key')
    if (header === null || !UNSAFE.has(request.method)) return run()
    const key = idempotencyKey(header)
    if (key === null) return plain(400, 'Malformed Idempotency-Key')
    const ttl = options.ttl ?? defaultTtl
    if (!Number.isSafeInteger(ttl) || ttl <= 0)
      throw new Error('[fyrqo] idempotent.ttl must be a positive integer in seconds')
    const body = await request.clone().arrayBuffer()
    const head = identify(ctx, scope)
    const all = new Uint8Array(head.length + body.byteLength)
    all.set(head)
    all.set(new Uint8Array(body), head.length)
    const f = toHex(await crypto.subtle.digest('SHA-256', all))
    const id = `fyrqo:idem:${scope}:${key}`
    const claimed = active.get(id)
    if (claimed) return conflict(claimed !== f)
    active.set(id, f)
    try {
      return await replay(ctx.kv, id, f, ttl, run)
    } finally {
      active.delete(id)
    }
  }
}

async function replay(
  kv: KvStore,
  id: string,
  f: string,
  ttl: number,
  run: () => Promise<Response>,
): Promise<Response> {
  const seen = await kv.get<Stored>(id)
  if (seen) {
    if (seen.f !== f || seen.s === undefined) return conflict(seen.f !== f)
    if (seen.error !== undefined) throw new HttpError(seen.s, seen.error)
    if (seen.stream) return plain(409, 'Event streams cannot be replayed')
    const headers = new Headers(seen.h ?? [])
    headers.set('idempotency-replayed', 'true')
    return new Response(empty(seen.s) ? null : unbase64url(seen.b ?? ''), {
      status: seen.s,
      headers,
    })
  }
  await kv.set(id, { f } satisfies Stored, { ttl: Math.min(ttl, IDEMPOTENCY_PENDING_TTL) })
  let response: Response
  try {
    response = await run()
  } catch (e) {
    // Redirects and deliberate client errors are completed operations, even when thrown.
    if (e instanceof Response) response = e
    else if (e instanceof HttpError && e.status >= 400 && e.status < 500) {
      await kv.set(id, { f, s: e.status, error: e.message } satisfies Stored, { ttl })
      throw e
    } else {
      await kv.delete(id)
      throw e
    }
  }
  // A server error may pass: the client can try again with the same key.
  if (response.status >= 500) {
    await kv.delete(id)
    return response
  }
  // A stream may never end. Keep a marker so a retry cannot repeat a completed side effect.
  if (
    response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ===
    'text/event-stream'
  ) {
    await kv.set(id, { f, s: response.status, stream: true } satisfies Stored, { ttl })
    return response
  }
  // Preserve the original body and status text. Only read a copy to populate the replay record.
  const bytes = new Uint8Array(await response.clone().arrayBuffer())
  // A session cookie is the first caller's, never replayed.
  const h = [...response.headers].filter(([k]) => k !== 'set-cookie')
  await kv.set(id, { f, s: response.status, h, b: base64url(bytes) } satisfies Stored, { ttl })
  return response
}
