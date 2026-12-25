import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import type { RouteDef } from '#router'
import { pathRules } from '#router/rules'
import { purgeCdn, purgeOwn, purgeRequest, withCdnTags } from '../../src/server/cdn.ts'
import { createHandler, revalidateTag } from '../../src/server/index.ts'
import { SSRNode } from '../../src/server/runtime.ts'

const manifest = { islands: {}, loader: '' }
const html = (path: string): Request =>
  new Request(`http://localhost${path}`, { headers: { accept: 'text/html' } })
const call = (method: string, path: string, init: RequestInit = {}): Request =>
  new Request(`http://localhost${path}`, { method, ...init })

// `revalidateTag` asks the CDN of every app made here, also those of the tests before: none is asked for real.
const real = globalThis.fetch
beforeEach(() => {
  globalThis.fetch = Object.assign(async () => new Response('{}'), { preconnect: real.preconnect })
})
afterAll(() => {
  globalThis.fetch = real
})

/** `/admin/items` under the `admin` layout: a page, and an endpoint with GET, POST and a PUT that never answers. */
function app(
  over: { layout?: RouteDef['layouts'][number]; route?: Partial<RouteDef> } = {},
  options: Parameters<typeof createHandler>[0]['options'] = {},
) {
  const routes: RouteDef[] = [
    {
      id: 'admin/items',
      pattern: '/admin/items',
      layouts: [over.layout ?? { default: (p) => p.children as never }],
      layoutIds: ['admin/+layout'],
      page: { default: () => new SSRNode('<p>items</p>') as never },
      endpoint: {
        GET: () => Response.json([], { headers: { 'x-own': 'handler' } }),
        POST: async ({ request }) => Response.json((await request.text()).length),
        PUT: () => new Promise<Response>(() => {}),
      },
      ...over.route,
    },
  ]
  return createHandler({ routes, manifest, options })
}

describe('precedence on the server', () => {
  test('the config path, the layout, the route, the method: the most specific wins per key', async () => {
    const handler = app(
      {
        layout: {
          default: (p) => p.children as never,
          rules: { cache: 'private', headers: { 'X-Level': 'layout' } },
        },
        route: {
          endpoint: {
            rules: { headers: { 'X-Level': 'route' } },
            GET: Object.assign(() => Response.json([]), {
              openapi: { rules: { cache: 'public, max-age=5' } },
            }),
          },
        },
      },
      { rules: pathRules({ '/**': { cache: 'no-store' }, '/admin/**': { timeout: 1000 } }) },
    )
    const get = await handler(call('GET', '/admin/items'))
    expect(get.headers.get('cache-control')).toBe('public, max-age=5')
    expect(get.headers.get('x-level')).toBe('route')
    const page = await handler(html('/admin/items'))
    expect(page.headers.get('cache-control')).toBe('private')
    expect(page.headers.get('x-level')).toBe('layout')
  })

  test('what the handler sets on its answer wins over every rule', async () => {
    const handler = app({
      route: {
        endpoint: {
          rules: { cache: 'no-store', headers: { 'X-Own': 'rule', 'X-Rule': '1' } },
          GET: () =>
            Response.json([], { headers: { 'x-own': 'handler', 'cache-control': 'max-age=1' } }),
        },
      },
    })
    const r = await handler(call('GET', '/admin/items'))
    expect(r.headers.get('cache-control')).toBe('max-age=1')
    expect(r.headers.get('x-own')).toBe('handler')
    expect(r.headers.get('x-rule')).toBe('1')
  })

  test('null turns off a path rule', async () => {
    const handler = app(
      { layout: { default: (p) => p.children as never, rules: { bodyLimit: null } } },
      { rules: pathRules({ '/**': { bodyLimit: 2 } }) },
    )
    const r = await handler(call('POST', '/admin/items', { body: 'hello' }))
    expect(await r.json()).toBe(5)
  })

  test('the shorthands still work: export const cache on the page', async () => {
    const handler = app({
      route: {
        page: { default: () => new SSRNode('<p/>') as never, cache: { public: true, maxAge: 9 } },
      },
    })
    expect((await handler(html('/admin/items'))).headers.get('cache-control')).toBe(
      'public, max-age=9',
    )
  })
})

describe('the server-only rules', () => {
  test('bodyLimit: a 413 for a body over it, with or without a length', async () => {
    const handler = app({}, { rules: pathRules({ '/admin/**': { bodyLimit: 4 } }) })
    expect((await handler(call('POST', '/admin/items', { body: '0123456789' }))).status).toBe(413)
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('0123456789'))
        c.close()
      },
    })
    const chunked = call('POST', '/admin/items', { body: stream, duplex: 'half' } as RequestInit)
    expect((await handler(chunked)).status).toBe(413)
    const ok = await handler(call('POST', '/admin/items', { body: 'abc' }))
    expect(await ok.json()).toBe(3)
  })

  test('timeout: past it, a 504', async () => {
    const handler = app({}, { rules: pathRules({ '/admin/**': { timeout: 5 } }) })
    expect((await handler(call('PUT', '/admin/items'))).status).toBe(504)
  })

  test('rateLimit from a layout counts under the layout', async () => {
    const handler = app({
      layout: {
        default: (p) => p.children as never,
        rules: { rateLimit: { limit: 1, window: 60 } },
      },
    })
    const first = await handler(call('GET', '/admin/items'))
    expect(first.headers.get('ratelimit-policy')).toBe('"admin/+layout";q=1;w=60')
    expect((await handler(call('GET', '/admin/items'))).status).toBe(429)
  })

  test('cors per method answers its preflights and its requests, not the other methods', async () => {
    const handler = app({
      route: {
        endpoint: {
          GET: () => Response.json([]),
          POST: Object.assign(() => Response.json(1), {
            openapi: { rules: { cors: { origins: ['https://app.test'] } } },
          }),
        },
      },
    })
    const origin = { origin: 'https://app.test' }
    const pre = await handler(
      call('OPTIONS', '/admin/items', {
        headers: { ...origin, 'access-control-request-method': 'POST' },
      }),
    )
    expect(pre.status).toBe(204)
    expect(pre.headers.get('access-control-allow-origin')).toBe('https://app.test')
    const post = await handler(call('POST', '/admin/items', { headers: origin, body: 'x' }))
    expect(post.headers.get('access-control-allow-origin')).toBe('https://app.test')
    const get = await handler(call('GET', '/admin/items', { headers: origin }))
    expect(get.headers.get('access-control-allow-origin')).toBeNull()
  })
})

describe('CDN purge by tag', () => {
  test('each host: its purge call and its tag header', () => {
    const env = (name: string) => `<${name}>`
    expect(purgeRequest({ host: 'cloudflare', env: {} }, ['a'], env)).toEqual({
      url: 'https://api.cloudflare.com/client/v4/zones/%3CCLOUDFLARE_ZONE_ID%3E/purge_cache',
      token: '<CLOUDFLARE_API_TOKEN>',
      body: { tags: ['a'] },
    })
    expect(purgeRequest({ host: 'netlify', env: { site: 'MY_SITE' } }, ['a'], env)).toEqual({
      url: 'https://api.netlify.com/api/v1/purge',
      token: '<NETLIFY_PURGE_API_TOKEN>',
      body: { site_id: '<MY_SITE>', cache_tags: ['a'] },
    })
    const vercel = purgeRequest({ host: 'vercel', env: {} }, ['a'], env)
    expect('url' in vercel && vercel.url).toBe(
      'https://api.vercel.com/v1/edge-cache/invalidate-by-tags?projectIdOrName=%3CVERCEL_PROJECT_ID%3E&teamId=%3CVERCEL_TEAM_ID%3E',
    )
    expect(purgeRequest({ host: 'cloudflare', env: {} }, ['a'], () => undefined)).toEqual({
      missing: ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ZONE_ID'],
    })
    const tagged = withCdnTags(new Response('x'), 'Cache-Tag', ['a', 'b'])
    expect(tagged.headers.get('cache-tag')).toBe('a,b')
  })

  /** `/news`, cached and tagged `news`, with these options and hooks. */
  const news = (
    options: NonNullable<Parameters<typeof createHandler>[0]['options']>,
    hooks?: Parameters<typeof createHandler>[0]['hooks'],
  ) =>
    createHandler({
      routes: [
        {
          id: 'news',
          pattern: '/news',
          layouts: [],
          endpoint: { revalidate: { after: 60, tags: ['news'] }, GET: () => Response.json(1) },
        },
      ],
      manifest,
      options,
      ...(hooks ? { hooks } : {}),
    })
  const TAG_HEADERS = ['cache-tag', 'vercel-cache-tag', 'netlify-cache-tag', 'surrogate-key']

  test('without app.cdn: no purge, no tag header and no log, whatever credentials the host has', async () => {
    let fetched = 0
    globalThis.fetch = Object.assign(
      async () => {
        fetched++
        return new Response('{}')
      },
      { preconnect: real.preconnect },
    )
    const errors: unknown[] = []
    const error = console.error
    console.error = (...m: unknown[]) => errors.push(m)
    try {
      // Each of the three hosts' credentials, as their adapters' environments would have them.
      for (const env of [
        { CLOUDFLARE_API_TOKEN: 't', CLOUDFLARE_ZONE_ID: 'z' },
        { VERCEL_TOKEN: 't', VERCEL_PROJECT_ID: 'p' },
        { NETLIFY_PURGE_API_TOKEN: 't', NETLIFY_SITE_ID: 's' },
      ]) {
        const r = await news({})(call('GET', '/news'), { env })
        for (const h of TAG_HEADERS) expect(r.headers.get(h)).toBeNull()
        await revalidateTag('news')
      }
    } finally {
      console.error = error
    }
    expect(fetched).toBe(0)
    expect(errors).toEqual([])
  })

  test("the app's own purge (cdn in src/hooks.ts) gets the tags; its failure is logged, never thrown", async () => {
    const purged: string[][] = []
    const handler = news(
      {},
      { cdn: { purge: async (tags) => void purged.push([...tags]), tagHeader: 'Surrogate-Key' } },
    )
    const r = await handler(call('GET', '/news'))
    expect(r.headers.get('surrogate-key')).toBe('news')
    await revalidateTag('news')
    expect(purged).toEqual([['news']])
    // No tagHeader: no header.
    const bare = await news({}, { cdn: { purge: async () => {} } })(call('GET', '/news'))
    for (const h of TAG_HEADERS) expect(bare.headers.get(h)).toBeNull()
    const logged: string[] = []
    const failing = {
      purge: async () => {
        throw new Error('down')
      },
    }
    await purgeOwn(failing, ['news'], (m) => logged.push(m))
    expect(logged).toEqual(['[fyrqo] CDN purge of news failed: down'])
  })

  test('app.cdn: { host }: revalidateTag purges that CDN; a failure is logged, never thrown', async () => {
    const sent: { url: string; auth: string | null; body: string }[] = []
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const r = new Request(input, init)
        sent.push({ url: r.url, auth: r.headers.get('authorization'), body: await r.text() })
        return sent.length > 1 ? new Response('nope', { status: 500 }) : new Response('{}')
      },
      { preconnect: real.preconnect },
    )
    const handler = news({ cdn: { host: 'cloudflare', env: {} } })
    const env = { CLOUDFLARE_API_TOKEN: 't0ken', CLOUDFLARE_ZONE_ID: 'z1' }
    const r = await handler(call('GET', '/news'), { env })
    expect(r.headers.get('cache-tag')).toBe('news')
    await revalidateTag('news')
    expect(sent).toEqual([
      {
        url: 'https://api.cloudflare.com/client/v4/zones/z1/purge_cache',
        auth: 'Bearer t0ken',
        body: '{"tags":["news"]}',
      },
    ])
    const logged: string[] = []
    await purgeCdn(
      { host: 'cloudflare', env: {} },
      ['news'],
      (n) => (n.endsWith('TOKEN') ? 't' : 'z'),
      (m) => logged.push(m),
    )
    expect(logged).toEqual(['[fyrqo] CDN purge (cloudflare) of news failed: 500 nope'])
    // This app stays registered for the test files after this one: without credentials it asks no CDN.
    await handler(call('GET', '/news'), { env: {} })
    await revalidateTag('news')
    expect(sent).toHaveLength(2)
  })
})

test('endpoint layout hooks enclose permitted requests and a denied guard stops the endpoint', async () => {
  const order: string[] = []
  const h = createHandler({
    manifest,
    routes: [
      {
        id: 'nested',
        pattern: '/nested/read',
        layouts: [],
        ruleLayouts: [
          {
            default: () => null,
            guard: ({ request }) => request.headers.has('x-accepted'),
            before: [
              () => {
                order.push('before')
              },
            ],
            after: [
              () => {
                order.push('after')
              },
            ],
          },
        ],
        endpoint: {
          GET: () => {
            order.push('get')
            return Response.json(1)
          },
        },
      },
    ],
  })
  expect((await h(call('GET', '/nested/read'))).status).toBe(403)
  expect(order).not.toContain('get')
  order.length = 0
  expect((await h(call('GET', '/nested/read', { headers: { 'x-accepted': '1' } }))).status).toBe(
    200,
  )
  expect(order).toEqual(['before', 'get', 'after'])
})

test('only POST selects the action and a GET endpoint alongside it does not hide it', async () => {
  let writes = 0
  const page = {
    default: () => null,
    action: () => {
      writes++
      return null
    },
  }
  const h = createHandler({
    manifest,
    routes: [
      { id: 'edit', pattern: '/edit', layouts: [], page },
      {
        id: 'read',
        pattern: '/read',
        layouts: [],
        page,
        endpoint: { GET: () => Response.json(1) },
      },
    ],
  })
  for (const method of ['DELETE', 'PUT', 'PATCH', 'OPTIONS']) {
    const r = await h(call(method, '/edit'))
    expect(r.status).toBe(405)
    expect(r.headers.get('allow')).toBe('GET, HEAD, POST')
  }
  expect(writes).toBe(0)
  await h(call('POST', '/read'))
  expect(writes).toBe(1)
})

test('seed and hot copy keep tags and rate metadata', async () => {
  let calls = 0
  const h = createHandler({
    manifest,
    options: {
      cache: { maxEntries: 2 },
      rateLimit: { '/feed/**': { limit: 30, window: 60, key: 'global' } },
    },
    seed: { 'GET /feed/a': { body: 'seed', headers: [], time: Date.now(), status: 200 } },
    routes: [
      {
        id: 'feed',
        pattern: '/feed/[id]',
        layouts: [],
        endpoint: {
          revalidate: { after: 60, tags: ['feed-test'] },
          GET: () => new Response(String(++calls)),
        },
      },
    ],
  })
  const load = (id: string) => h(call('GET', '/feed/' + id))
  const first = await load('a')
  expect(first.headers.has('ratelimit')).toBe(true)
  expect(await first.text()).toBe('seed')
  await revalidateTag('feed-test')
  expect(await (await load('a')).text()).toBe('1')
  await load('b')
  await load('a')
  await load('c')
  await revalidateTag('feed-test')
  expect((await load('a')).headers.get('x-fyrqo-cache')).toBe('MISS')
})
