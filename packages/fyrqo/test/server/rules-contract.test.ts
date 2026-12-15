/**
 * Route rules (RFC 0019 §7) where they meet the API contract (security, versions, deprecation): the same answers as
 * `crates/fyrqo/tests/rules_contract.rs` on the Rust runtime.
 */
import { describe, expect, test } from 'bun:test'
import { route } from '../../src/openapi/route.ts'
import { s } from '../../src/openapi/schema.ts'
import type { RouteDef } from '../../src/router/index.ts'
import { pathRules } from '../../src/router/rules.ts'
import { type AppOptions, createHandler } from '../../src/server/handler.ts'
import { json } from '../../src/server/index.ts'

const version = { header: 'Api-Version', prefix: '', segment: 'v{version}', default: '1' }
const bearer = { type: 'http' as const, scheme: 'bearer' }

function app(routes: RouteDef[], options: Partial<AppOptions> = {}) {
  return createHandler({
    manifest: { islands: {}, loader: '' },
    routes,
    options: {
      trustedOrigins: [],
      builtins: [],
      dev: false,
      api: { version, security: { bearer }, securityCheck: 'enforce' },
      ...options,
    },
    hooks: { audit: () => {} },
  })
}
const endpoint = (pattern: string, e: NonNullable<RouteDef['endpoint']>): RouteDef => ({
  id: pattern,
  pattern,
  layouts: [],
  endpoint: e,
})
const send = (h: ReturnType<typeof app>, path: string, init: RequestInit = {}) =>
  h(new Request(`http://localhost${path}`, init))

describe('a version picked by its header', () => {
  /** `/v1/slow` never answers within its `timeout`; `/v2/slow` has none. */
  const slow = [
    endpoint('/v1/slow', {
      GET: route(
        { deprecated: '2026-12-01', rules: { timeout: 5 } },
        () => new Promise<Response>(() => {}),
      ),
    }),
    endpoint('/v2/slow', { GET: () => json({ v: 2 }) }),
  ]

  test("has its version's timeout, and the 504 is the operation's answer", async () => {
    const h = app(slow)
    for (const headers of [{}, { 'api-version': '1' }]) {
      const r = await send(h, '/slow', { headers })
      expect(r.status).toBe(504)
      expect(r.headers.get('vary')).toBe('Api-Version')
      expect(r.headers.get('deprecation')).toBe('@1796083200')
    }
    const v2 = await send(h, '/slow', { headers: { 'api-version': '2' } })
    expect(await v2.json()).toEqual({ v: 2 })
  })

  test("has the path rules of the URL requested, under its route's", async () => {
    const h = app(slow, {
      rules: pathRules({ '/v2/**': { cache: 'private' }, '/slow': { cache: 'max-age=7' } }),
    })
    const r = await send(h, '/slow', { headers: { 'api-version': '2' } })
    expect(r.headers.get('cache-control')).toBe('max-age=7')
    expect((await send(h, '/v2/slow')).headers.get('cache-control')).toBe('private')
  })

  test("is never served from the response cache, which its rules' `revalidate` keeps by URL", async () => {
    let n = 0
    const h = app([
      endpoint('/v1/count', {
        rules: { revalidate: 60, cache: 'public, max-age=60' },
        GET: () => json({ n: ++n }),
      }),
    ])
    for (const expected of [1, 2]) {
      const r = await send(h, '/count', { headers: { 'api-version': '1' } })
      expect(await r.json()).toEqual({ n: expected })
      // Its rules' `Cache-Control` all the same, and `Vary` for the caches after it.
      expect(r.headers.get('cache-control')).toBe('public, max-age=60')
      expect(r.headers.get('vary')).toBe('Api-Version')
    }
    // By its own URL: the response cache's copy.
    expect(await (await send(h, '/v1/count')).json()).toEqual({ n: 3 })
    expect(await (await send(h, '/v1/count')).json()).toEqual({ n: 3 })
  })

  test("a preflight gets the default version's CORS: a browser sends no version header", async () => {
    const cors = { origins: ['https://app.test'] }
    const h = app([
      endpoint('/v1/items', { POST: route({ rules: { cors } }, () => json(true)) }),
      endpoint('/v2/items', { POST: () => json(true) }),
    ])
    const ask = { origin: 'https://app.test', 'access-control-request-method': 'POST' }
    const r = await send(h, '/items', { method: 'OPTIONS', headers: ask })
    expect(r.status).toBe(204)
    expect(r.headers.get('access-control-allow-origin')).toBe('https://app.test')
    // One that does name a version gets that version's.
    const v2 = await send(h, '/items', {
      method: 'OPTIONS',
      headers: { ...ask, 'api-version': '2' },
    })
    expect(v2.headers.get('access-control-allow-origin')).toBeNull()
  })
})

describe('a secured operation with rules', () => {
  /** `POST /upload`: a bearer token, a body of at most 4 bytes, 2 requests a minute. */
  const upload = (reads: { n: number }) =>
    app([
      endpoint('/upload', {
        POST: route(
          {
            security: ['bearer'],
            body: s.string(),
            rules: { bodyLimit: 4, rateLimit: { limit: 2, window: 60 } },
          },
          async (_ctx, { body }) => {
            reads.n++
            return json(body.length)
          },
        ),
      }),
    ])
  // `duplex` is a stream body's (the Fetch standard), which the DOM types lack: added to the init, not cast.
  const post = (body: BodyInit, headers: Record<string, string> = {}): RequestInit =>
    Object.assign(
      { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body },
      { duplex: 'half' },
    )
  const token = { authorization: 'Bearer t' }

  test('a missing credential is a 401 before the body limit: the 413 is for a caller that may call it', async () => {
    const reads = { n: 0 }
    const up = upload(reads)
    const over = await send(up, '/upload', post('"0123456789"'))
    expect(over.status).toBe(401)
    expect(over.headers.get('www-authenticate')).toBe('Bearer')
    const r = await send(up, '/upload', post('"0123456789"', token))
    expect(r.status).toBe(413)
    expect(reads.n).toBe(0)
  })

  test('a body without a length is not read for a request without the credential', async () => {
    let pulled = 0
    // Pulled on a read only (no queue to fill ahead).
    const body = () =>
      new ReadableStream(
        {
          pull(c) {
            pulled++
            c.enqueue(new TextEncoder().encode('"0123456789"'))
            c.close()
          },
        },
        { highWaterMark: 0 },
      )
    const h = upload({ n: 0 })
    const r = await send(h, '/upload', post(body()))
    expect(r.status).toBe(401)
    expect(pulled).toBe(0)
    // With it, the body is read up to the limit, and refused.
    expect((await send(h, '/upload', post(body(), token))).status).toBe(413)
    expect(pulled).toBe(1)
  })

  test('the rate limit comes first of all: a refused request is a 429, credential or not', async () => {
    const h = upload({ n: 0 })
    expect((await send(h, '/upload', post('"ab"', token))).status).toBe(200)
    expect((await send(h, '/upload', post('"0123456789"'))).status).toBe(401)
    expect((await send(h, '/upload', post('"0123456789"'))).status).toBe(429)
  })
})
