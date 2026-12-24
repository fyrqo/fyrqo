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
import { definePlugin, pluginHost } from '../../src/server/plugins.ts'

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
      // `Accept`: a browser gets the error page.
      expect(r.headers.get('vary')).toBe('Accept, Api-Version')
      expect(r.headers.get('deprecation')).toBe('@1796083200')
    }
    const v2 = await send(h, '/slow', { headers: { 'api-version': '2' } })
    expect(await v2.json()).toEqual({ v: 2 })
  })

  test("has the path rules of the URL requested, under its route's", async () => {
    const h = app(slow, {
      rules: pathRules({ '/v2/**': { cache: 'private' }, '/slow': { cache: 'max-age=7' } }),
    })
    // Both match the request (below): the order written decides.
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

describe("an endpoint's rules by path, however the request names its version", () => {
  const ok = () => json(true)
  const routes = [
    endpoint('/v1/items', { GET: ok, POST: ok }),
    endpoint('/v2/items', { GET: ok, POST: ok }),
    endpoint('/health', { GET: ok }),
  ]
  /** `/v1/items`: by its path, by the header, and as the default version. */
  const asV1: [string, Record<string, string>][] = [
    ['/v1/items', {}],
    ['/items', { 'api-version': '1' }],
    ['/items', {}],
  ]
  const asV2: [string, Record<string, string>][] = [
    ['/v2/items', {}],
    ['/items', { 'api-version': '2' }],
  ]

  test('a rate limit for /v1/items counts all of its requests together', async () => {
    const h = app(routes, { rateLimit: { '/v1/items': { limit: 3, window: 60 } } })
    for (const [path, headers] of asV1) expect((await send(h, path, { headers })).status).toBe(200)
    for (const [path, headers] of asV1) {
      const refused = await send(h, path, { headers })
      expect(refused.status).toBe(429)
      expect(refused.headers.get('ratelimit-policy')).toBe('"/v1/items";q=3;w=60')
    }
    for (const [path, headers] of asV2) expect((await send(h, path, { headers })).status).toBe(200)
  })

  test('the config rules and header rules for /v1/** hold for all of them, and for no other version', async () => {
    const h = app(routes, {
      rules: pathRules({
        '/v1/**': { cache: 'no-store', bodyLimit: 2, cors: { origins: ['https://app.test'] } },
      }),
      headers: [{ path: '/v1/**', set: { 'X-Version': 'one' }, remove: [] }],
    })
    const origin = 'https://app.test'
    const json = { 'content-type': 'application/json' }
    const seen = async (path: string, headers: Record<string, string>) => {
      const r = await send(h, path, { headers: { ...headers, origin } })
      const body = { method: 'POST', headers: { ...json, ...headers }, body: '"0123456789"' }
      const names = ['cache-control', 'x-version', 'access-control-allow-origin']
      return [...names.map((n) => r.headers.get(n)), (await send(h, path, body)).status]
    }
    for (const [path, headers] of asV1)
      expect(await seen(path, headers)).toEqual(['no-store', 'one', origin, 413])
    for (const [path, headers] of [...asV2, ['/health', {}]] as const)
      expect((await seen(path, headers)).slice(0, 3)).toEqual([null, null, null])
  })

  test('a rule for the path asked for holds there, for each version, and leaves the versioned path alone', async () => {
    const h = app(routes, {
      rateLimit: { '/items': { limit: 2, window: 60 } },
      headers: [{ path: '/items', set: { 'X-Asked': 'yes' }, remove: [] }],
    })
    for (const headers of [{}, { 'api-version': '2' }])
      expect((await send(h, '/items', { headers })).headers.get('x-asked')).toBe('yes')
    expect((await send(h, '/items')).status).toBe(429)
    const direct = await send(h, '/v2/items')
    expect([direct.status, direct.headers.get('x-asked')]).toEqual([200, null])
  })

  test("a preflight for the default version gets the CORS of that version's path", async () => {
    const h = app(routes, {
      rules: pathRules({ '/v1/**': { cors: { origins: ['https://app.test'] } } }),
    })
    const ask = { origin: 'https://app.test', 'access-control-request-method': 'POST' }
    for (const path of ['/v1/items', '/items']) {
      const r = await send(h, path, { method: 'OPTIONS', headers: ask })
      expect([r.status, r.headers.get('access-control-allow-origin')]).toEqual([204, ask.origin])
    }
  })

  test('a malformed param of a version is a 400, as on its own path', async () => {
    const h = app([endpoint('/v1/users/[id]', { GET: ok })])
    for (const path of ['/v1/users/%E0', '/users/%E0'])
      expect((await send(h, path)).status).toBe(400)
  })

  test('a 500 of the framework has the header rules of both paths too', async () => {
    const h = createHandler({
      manifest: { islands: {}, loader: '' },
      routes,
      options: {
        api: { version },
        headers: [{ path: '/v1/**', set: { 'X-Version': 'one' }, remove: [] }],
      },
      hooks: {
        handle: async ({ ctx, resolve }) => {
          const response = await resolve(ctx)
          // An answer the framework fails to finish: past the app's error pages.
          return Object.defineProperty(response, 'headers', {
            get: () => {
              throw new Error('broken')
            },
          })
        },
      },
    })
    const { error } = console
    console.error = () => {}
    try {
      for (const [path, headers] of asV1) {
        const r = await send(h, path, { headers })
        expect([r.status, r.headers.get('x-version')]).toEqual([500, 'one'])
      }
    } finally {
      console.error = error
    }
  })
})

describe('ctx.route.id in `handle`', () => {
  const page = { default: () => null as never }
  /** What `handle` sees before `resolve`, and what a `before` hook sees after it. */
  const watch = (options: Partial<AppOptions> = {}, more: RouteDef[] = []) => {
    const seen: (string | null)[] = []
    const h = createHandler({
      manifest: { islands: {}, loader: '' },
      routes: [
        endpoint('/v1/admin/users', { GET: () => json(true) }),
        { id: '(app)/blog/[slug]', pattern: '/blog/[slug]', layouts: [], page },
        ...more,
      ],
      channels: { chat: {} },
      options: {
        api: { version },
        builtins: [{ path: '/docs/api', type: 'text/html', body: 'docs' }],
        ...options,
      },
      hooks: {
        handle: ({ ctx, resolve }) => {
          seen.push(ctx.route.id)
          return resolve(ctx)
        },
        before: [({ route }) => void seen.push(route.id)],
      },
    })
    return async (path: string, headers: Record<string, string> = {}) => {
      seen.length = 0
      await send(h, path, { headers })
      return [...seen]
    }
  }

  test('is the route that answers, as the hooks after it see it: of a version, however it is named', async () => {
    const see = watch()
    const users = ['/v1/admin/users', '/v1/admin/users']
    expect(await see('/v1/admin/users')).toEqual(users)
    expect(await see('/admin/users', { 'api-version': '1' })).toEqual(users)
    expect(await see('/admin/users')).toEqual(users)
    expect(await see('/blog/a')).toEqual(['/blog/[slug]', '/blog/[slug]'])
    expect(await see('/_fyrqo/ch/chat')).toEqual(['/_fyrqo/ch/chat', '/_fyrqo/ch/chat'])
  })

  test('is null where no route answers: a 404, a malformed address, a route not served, a built-in page', async () => {
    const rest: RouteDef = {
      id: '/files/[...path]',
      pattern: '/files/[...path]',
      layouts: [],
      page,
    }
    const see = watch({ routes: { exclude: [{ path: '/v1/admin' }] } }, [rest])
    for (const path of ['/nope', '/blog/%E0', '/v1/admin/users', '/admin/users', '/docs/api'])
      expect(await see(path)).toEqual([null])
    expect(await see('/files/a')).toEqual(['/files/[...path]', '/files/[...path]'])
  })

  test('is read again for an address the hook changed, and stays the one that answered after `resolve`', async () => {
    const seen: (string | null)[] = []
    const h = createHandler({
      manifest: { islands: {}, loader: '' },
      routes: [endpoint('/a', { GET: () => json('a') }), endpoint('/b', { GET: () => json('b') })],
      hooks: {
        handle: async ({ ctx, resolve }) => {
          seen.push(ctx.route.id)
          ctx.url.pathname = '/b'
          seen.push(ctx.route.id)
          const response = await resolve(ctx)
          seen.push(ctx.route.id)
          return response
        },
      },
    })
    expect(await (await send(h, '/a')).json()).toBe('b')
    expect(seen).toEqual(['/a', '/b', '/b'])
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

describe('a cross-site form post to a secured operation', () => {
  const reads = { n: 0 }
  const h = app([
    endpoint('/upload', {
      POST: route({ security: ['bearer'], body: s.string(), rules: { bodyLimit: 4 } }, async () => {
        reads.n++
        return json(true)
      }),
    }),
  ])
  const form = (headers: Record<string, string> = {}): RequestInit => ({
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      origin: 'https://elsewhere.example',
      ...headers,
    },
    body: 'a=0123456789',
  })

  test('is a 401 without the credential, a 403 with it, before the body limit and the app', async () => {
    const bare = await send(h, '/upload', form())
    expect(bare.status).toBe(401)
    // With the credential (a cookie scheme sends it from any site), the forged post: before the 413.
    const forged = await send(h, '/upload', form({ authorization: 'Bearer t' }))
    expect(forged.status).toBe(403)
    expect(reads.n).toBe(0)
  })
})

describe('app.trailingSlash with rules and versions (the same in crates/fyrqo/tests/rules_contract.rs)', () => {
  const slow = [
    endpoint('/v1/slow', {
      GET: route({ rules: { timeout: 5 } }, () => new Promise<Response>(() => {})),
    }),
    endpoint('/v2/slow', { GET: () => json({ v: 2 }) }),
    endpoint('/upload', { POST: route({ security: ['bearer'] }, () => json(true)) }),
  ]
  const v2 = { headers: { 'api-version': '2' } }

  test('never: the 308 comes first, before the version, the credential and the rules', async () => {
    const h = app(slow)
    const r = await send(h, '/slow/?a=1', v2)
    expect([r.status, r.headers.get('location')]).toEqual([308, '/slow?a=1'])
    expect((await send(h, '/upload/', { method: 'POST' })).status).toBe(308)
  })

  test('always: the 308 to the slash first; the URL with it gets the version', async () => {
    const h = app(slow, { trailingSlash: 'always' })
    expect((await send(h, '/slow', v2)).headers.get('location')).toBe('/slow/')
    expect(await (await send(h, '/slow/', v2)).json()).toEqual({ v: 2 })
  })

  test('ignore: the version and the path rules of the path without the slash', async () => {
    const h = app(slow, {
      trailingSlash: 'ignore',
      // `/slow/*` would match `/slow/` as written (an empty last segment), not `/slow`.
      rules: pathRules({ '/slow': { cache: 'max-age=7' }, '/slow/*': { cache: 'private' } }),
    })
    const r = await send(h, '/slow/', v2)
    expect(await r.json()).toEqual({ v: 2 })
    expect(r.headers.get('cache-control')).toBe('max-age=7')
    // No header: the default version's, with its timeout.
    expect((await send(h, '/slow/')).status).toBe(504)
  })

  test('a built-in page (the API reference at /docs/api) follows it, its 308 included', async () => {
    const builtins = [{ path: '/docs/api', type: 'text/html; charset=utf-8', body: '<p>docs</p>' }]
    const never = app([], { builtins })
    expect((await send(never, '/docs/api/')).headers.get('location')).toBe('/docs/api')
    expect(await (await send(never, '/docs/api')).text()).toBe('<p>docs</p>')
    const always = app([], { builtins, trailingSlash: 'always' })
    expect((await send(always, '/docs/api')).headers.get('location')).toBe('/docs/api/')
    expect(await (await send(always, '/docs/api/')).text()).toBe('<p>docs</p>')
    const ignore = app([], { builtins, trailingSlash: 'ignore' })
    for (const path of ['/docs/api', '/docs/api/'])
      expect(await (await send(ignore, path)).text()).toBe('<p>docs</p>')
  })
})

describe('plugins with the API contract (RFC 0031 §1)', () => {
  /** An app with one plugin that records its rule and the answer's lifecycle headers its `after` sees. */
  const recorded = (routes: RouteDef[]) => {
    const seen: unknown[] = []
    const watch = definePlugin({
      name: 'watch',
      before: (_ctx, rule) => void seen.push(rule ?? 'none'),
      after: ({ response }) =>
        void seen.push(`after ${response.status} ${response.headers.get('deprecation') ?? '-'}`),
    })
    const plugins = pluginHost([watch], routes)
    const h = createHandler({
      manifest: { islands: {}, loader: '' },
      routes,
      plugins,
      options: {
        trustedOrigins: [],
        builtins: [],
        dev: false,
        api: { version, security: { bearer }, securityCheck: 'enforce' },
      },
      hooks: { audit: () => {} },
    })
    return { h, seen }
  }
  /** `route({ … rules })` with the plugin's key, set as written (no plugin is installed for the framework's types). */
  const withWatch = <T extends object>(handler: T, rule: unknown): T => {
    const meta: unknown = Reflect.get(handler, 'openapi')
    Object.assign(Object(meta), { rules: { watch: rule } })
    return handler
  }

  test('a missing credential (401) runs nothing of the plugins', async () => {
    const { h, seen } = recorded([
      endpoint('/secret', { GET: route({ security: ['bearer'] }, () => json(true)) }),
    ])
    expect((await send(h, '/secret')).status).toBe(401)
    expect(seen).toEqual([])
    const ok = await send(h, '/secret', { headers: { authorization: 'Bearer t' } })
    expect(ok.status).toBe(200)
    expect(seen).toEqual(['none', 'after 200 -'])
  })

  test("an endpoint picked by its version header: its version's rules, and after sees its lifecycle", async () => {
    const { h, seen } = recorded([
      endpoint('/v1/items', {
        GET: withWatch(
          route({ deprecated: '2026-12-01' }, () => json(1)),
          'v1',
        ),
      }),
      endpoint('/v2/items', {
        GET: withWatch(
          route({}, () => json(2)),
          'v2',
        ),
      }),
    ])
    expect(await (await send(h, '/items', { headers: { 'api-version': '2' } })).json()).toBe(2)
    expect(await (await send(h, '/items')).json()).toBe(1)
    expect(seen).toEqual(['v2', 'after 200 -', 'v1', 'after 200 @1796083200'])
  })

  test("a timeout's 504 goes through the plugins' after, as any answer does", async () => {
    const { h, seen } = recorded([
      endpoint('/v1/slow', {
        GET: route({ rules: { timeout: 5 } }, () => new Promise<Response>(() => {})),
      }),
    ])
    expect((await send(h, '/slow')).status).toBe(504)
    expect(seen).toEqual(['none', 'after 504 -'])
  })
})
