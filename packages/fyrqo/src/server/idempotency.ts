/**
 * Idempotency keys (RFC 0018, draft-ietf-httpapi-idempotency-key-header): a request that repeats an
 * `Idempotency-Key` gets the first answer again instead of running twice. Stored in `ctx.kv`; the Rust runtime
 * stores and answers the same (crates/fyrqo/src/idempotency.rs).
 */

import {
  IDEMPOTENCY_KV_PREFIX,
  IDEMPOTENCY_MAX_BYTES,
  IDEMPOTENCY_MAX_ENTRIES,
  IDEMPOTENCY_PENDING_TTL,
  IDEMPOTENCY_RETRY_AFTER,
  IDEMPOTENCY_TTL,
} from '#config/defaults'
import { isBodyless } from '#config/http'
import { SharedRun } from '#config/shared-run'
import { base64url, toHex, unbase64url } from '#config/text'
import { type ClientKeys, paced } from '#data'
import type { EndpointModule, RequestContext } from '#router'
import type { ApiOptions } from '#spec'
import { waitUntil } from './cache.ts'
import { platformOf } from './context-parts.ts'
import { cookieNamed } from './cookies.ts'
import { typedHeaders, utf8Text } from './kept-body.ts'
import { type HttpError, refusal, UNSAFE } from './responses.ts'

type Idempotent = NonNullable<EndpointModule['idempotent']>
type Replay = (
  ctx: RequestContext,
  scope: string,
  options: Idempotent,
  run: () => Promise<Response>,
) => Promise<Response>

/**
 * What `ctx.kv` holds for a key: the answer, under `ANSWERS`. While the request runs, a note with its fingerprint only,
 * under `NOTES`: Workers KV takes one write per second to a key, and most requests are done sooner.
 */
const ANSWERS = `${IDEMPOTENCY_KV_PREFIX}:`
const NOTES = `${IDEMPOTENCY_KV_PREFIX}-run:`

/** What `ctx.kv` in memory has room for. */
const keys: ClientKeys = {
  prefix: IDEMPOTENCY_KV_PREFIX,
  entries: IDEMPOTENCY_MAX_ENTRIES,
  bytes: IDEMPOTENCY_MAX_BYTES,
  bytesOf: (text) => text.length,
  full: () =>
    console.warn(
      '[fyrqo] ctx.kv in memory has no room for more Idempotency-Keys, so the oldest are dropped before their `ttl` and a repeat of one runs again. Keep them in a stored driver (`data.kv`), and limit such routes with `rateLimit`.',
    ),
}

interface Stored {
  f: string
  s?: number
  stream?: boolean
  h?: [string, string][]
  b?: string
}

/** The key of an `Idempotency-Key` header (a structured-field string, or bare), or `null` if malformed. */
export function idempotencyKey(header: string): string | null {
  const key = /^"(.*)"$/.exec(header.trim())?.[1] ?? header.trim()
  return key.length > 0 && key.length <= 255 && /^[\x21\x23-\x5b\x5d-\x7e]+$/.test(key) ? key : null
}

const refused = (ctx: RequestContext, ...why: [number, string, Record<string, string>?]) =>
  refusal({ set: ctx.setHeader }, ...why)

const conflict = (ctx: RequestContext, changed: boolean): HttpError =>
  changed
    ? refused(ctx, 422, 'Idempotency-Key reused for a different request')
    : refused(ctx, 409, 'A request with this Idempotency-Key is in progress', {
        'retry-after': String(IDEMPOTENCY_RETRY_AFTER),
      })

/** Whether an answer says that the write was not made. It takes no key, so the client can correct it, or try again. */
const failed = (status: number) => status >= 400

/**
 * What a request sent: its type, and its body in one part. A form with files has a boundary in both, which a client
 * makes anew each time it sends the form: its type is without it here, and its body in the parts between.
 */
function sent(type: string, body: Uint8Array): { type: string; parts: Uint8Array[] } {
  const [, kind, boundary, rest] =
    /^(multipart\/form-data;.*?)boundary="?([^";]+)(.*)$/.exec(type) ?? []
  if (!boundary) return { type, parts: [body] }
  const marker = new TextEncoder().encode(`\n--${boundary}`)
  const parts: Uint8Array[] = []
  let from = 0
  // (The one that begins the body has no line before it.)
  let line = -1
  do {
    if (marker.every((byte, i) => i === 0 || body[line + i] === byte)) {
      parts.push(body.subarray(from, line + 3))
      from = line + marker.length
    }
    line = body.indexOf(10, line + 1)
  } while (line >= 0)
  return { type: `${kind}${rest}`, parts: [...parts, body.subarray(from)] }
}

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
  return (ctx: RequestContext, scope: string, body: Uint8Array): Uint8Array<ArrayBuffer> => {
    const { request, url } = ctx
    const { type, parts } = sent(request.headers.get('content-type') ?? '', body)
    const values = [
      scope,
      request.method,
      url.host,
      url.pathname + url.search,
      ctx.tls.peer?.fingerprint256 ?? '',
    ]
    for (const name of fields)
      values.push(`h${name}`, name === 'content-type' ? type : (request.headers.get(name) ?? ''))
    for (const name of credentials)
      values.push(`c${name}`, cookieNamed(request.headers.get('cookie'), name) ?? '')
    // Where the boundary stood: a line of a file that looks like the end of a part is not one.
    if (parts.length > 1) values.push(parts.map((part) => part.length).join())
    const head = new TextEncoder().encode(`${JSON.stringify(values)}\n`)
    const all = new Uint8Array(head.length + body.length)
    all.set(head)
    let size = head.length
    for (const part of parts) {
      all.set(part, size)
      size += part.length
    }
    return all.subarray(0, size)
  }
}

/** A request with a key that this handler runs. */
interface Claim {
  f: string
  run: SharedRun<Response>
}

/** Drops the oldest claim when its request was ended by the host, long ago, and nobody has asked for it since. */
function sweep(claims: Map<string, Claim>): void {
  for (const [name, claim] of claims) {
    if (claim.run.over)
      void claim.run.goesOn().then((on) => {
        if (!on && claims.get(name) === claim) claims.delete(name)
      })
    return
  }
}

/** Reserve a key on this handler before the first asynchronous KV lookup, even for an external driver. */
function replays(api?: ApiOptions, defaultTtl = IDEMPOTENCY_TTL): Replay {
  const claims = new Map<string, Claim>()
  const identify = identity(api)
  return async (ctx, scope, options, run) => {
    const { request } = ctx
    const header = request.headers.get('idempotency-key')
    if (header === null || !UNSAFE.has(request.method)) return run()
    const key = idempotencyKey(header)
    if (key === null) throw refused(ctx, 400, 'Malformed Idempotency-Key')
    const ttl = options.ttl ?? defaultTtl
    if (!Number.isSafeInteger(ttl) || ttl <= 0)
      throw new Error('[fyrqo] idempotent.ttl must be a positive integer in seconds')
    const body = new Uint8Array(await request.clone().arrayBuffer())
    const f = toHex(await crypto.subtle.digest('SHA-256', identify(ctx, scope, body)))
    const name = `${scope}:${key}`
    for (let held = claims.get(name); held; held = claims.get(name)) {
      if (await held.run.goesOn()) {
        // A Worker warns of a promise that settles after a request which looked at it has ended: this one lasts as long.
        waitUntil(platformOf(ctx), held.run.ended)
        throw conflict(ctx, held.f !== f)
      }
      // The host ended its request on the way. The note in the store still says how long to wait.
      if (claims.get(name) === held) claims.delete(name)
    }
    sweep(claims)
    const mine: Claim = {
      f,
      run: new SharedRun(async () => {
        try {
          return await replay(ctx, name, f, ttl, run)
        } finally {
          if (claims.get(name) === mine) claims.delete(name)
        }
      }, IDEMPOTENCY_PENDING_TTL * 1000),
    }
    claims.set(name, mine)
    // The client that lost its connection comes again for this answer.
    waitUntil(platformOf(ctx), mine.run.done)
    return mine.run.result()
  }
}

async function replay(
  ctx: RequestContext,
  name: string,
  f: string,
  ttl: number,
  run: () => Promise<Response>,
): Promise<Response> {
  const { kv } = ctx
  const platform = platformOf(ctx)
  const id = ANSWERS + name
  const note = NOTES + name
  const [answered, begun] = await Promise.all([kv.get<Stored>(id), kv.get<Stored>(note)])
  // (Up to 0.23 a store got refusals too.)
  const seen = answered && !failed(answered.s ?? 0) ? answered : begun
  if (seen) {
    if (seen.f !== f || seen.s === undefined) throw conflict(ctx, seen.f !== f)
    if (seen.stream) throw refused(ctx, 409, 'Event streams cannot be replayed')
    const headers = new Headers(seen.h ?? [])
    headers.set('idempotency-replayed', 'true')
    return new Response(isBodyless(seen.s) ? null : unbase64url(seen.b ?? ''), {
      status: seen.s,
      headers,
    })
  }
  const pending = { ttl: Math.min(ttl, IDEMPOTENCY_PENDING_TTL) }
  await paced(() => kv.set(note, { f } satisfies Stored, pending))
  // From here on the request has run: its client gets the answer, whatever the store does with the record.
  const keep = (answer: Omit<Stored, 'f'>): Promise<void> =>
    kv.set(id, { f, ...answer } satisfies Stored, { ttl }).catch((e) => {
      console.error(
        '[fyrqo] the answer to an Idempotency-Key was not kept, so a repeat gets a 409 and later runs again:',
        e,
      )
    })
  // The client can try again with the same key. Workers KV may take that a second later only.
  const release = (): Promise<void> =>
    kv.delete(note).catch(() => {
      const later = paced(() => kv.delete(note)).catch((e) => {
        console.error('[fyrqo] an Idempotency-Key stays in use for a while after an error:', e)
      })
      waitUntil(platform, later)
    })
  let response: Response
  try {
    response = await run()
  } catch (e) {
    if (!(e instanceof Response)) {
      await release()
      throw e
    }
    // A redirect ends a completed write, also when it is thrown.
    response = e
  }
  if (failed(response.status)) {
    await release()
    return response
  }
  // A stream may never end. Keep a marker so a retry cannot repeat a completed side effect.
  if (
    response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ===
    'text/event-stream'
  ) {
    await keep({ s: response.status, stream: true })
    return response
  }
  // Preserve the original body and status text. Only read a copy to populate the replay record.
  const blob = await response.clone().blob()
  const bytes = await blob.arrayBuffer()
  // A session cookie is the first caller's, never replayed.
  const all = utf8Text(bytes) === undefined ? [...response.headers] : typedHeaders(response, blob)
  const h = all.filter(([k]) => k !== 'set-cookie')
  await keep({ s: response.status, h, b: base64url(new Uint8Array(bytes)) })
  return response
}

/** The `idempotency()` plugin's code on the server (RFC 0031 §1): a handler gets it only when the app uses it. */
export const idempotencyCode = { keys, replays }
