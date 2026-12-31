import { describe, expect, test } from 'bun:test'
import type { HeadData, RouteDef } from '#router'
import { etag } from '../../src/server/handler.ts'
import type { Handle } from '../../src/server/index.ts'
import { createHandler, error, json, notFound, redirect } from '../../src/server/index.ts'
import { SSRNode } from '../../src/server/runtime.ts'

const manifest = { islands: {}, loader: '' }
const html = { accept: 'text/html' }
const routes: RouteDef[] = [
  {
    id: '/',
    pattern: '/',
    layouts: [],
    page: {
      default: (p) => new SSRNode(`<p>user ${String(p.data)}</p>`) as never,
      loader: (ctx) => ctx.locals.user,
    },
  },
  { id: '/api', pattern: '/api', layouts: [], endpoint: { GET: () => json({ ok: true }) } },
  {
    id: '/private',
    pattern: '/private',
    layouts: [],
    page: { default: () => new SSRNode('<p>secret</p>') as never, cache: 'no-store' },
  },
  {
    id: '/stream',
    pattern: '/stream',
    layouts: [],
    endpoint: {
      GET: () => new Response(new ReadableStream({ pull: (c) => c.enqueue(new Uint8Array(1)) })),
    },
  },
]

describe('conditional requests and HEAD', () => {
  // `app.etag: true`: ETags are opt-in (RFC 0031).
  const handler = createHandler({ routes, manifest, options: { etag: true } })

  test('by default no ETag, and If-None-Match is not answered', async () => {
    const plain = createHandler({ routes, manifest })
    const page = await plain(
      new Request('http://x/', { headers: { ...html, 'if-none-match': '*' } }),
    )
    expect(page.status).toBe(200)
    expect(page.headers.get('etag')).toBeNull()
    expect((await plain(new Request('http://x/api'))).headers.get('etag')).toBeNull()
  })

  test('pages and JSON get a weak ETag; If-None-Match answers 304 with no body', async () => {
    const page = await handler(new Request('http://x/', { headers: html }))
    const tag = page.headers.get('etag') as string
    expect(tag).toBe(etag(await page.text()))
    expect(tag).toMatch(/^W\/"/)
    for (const match of [tag, tag.slice(2), `"other", ${tag}`, '*']) {
      const again = await handler(
        new Request('http://x/', { headers: { ...html, 'if-none-match': match } }),
      )
      expect(again.status).toBe(304)
      expect(await again.text()).toBe('')
      expect(again.headers.get('etag')).toBe(tag)
      expect(again.headers.get('cache-control')).toBe('no-cache')
    }
    const changed = await handler(
      new Request('http://x/', { headers: { ...html, 'if-none-match': '"nope"' } }),
    )
    expect(changed.status).toBe(200)
    const api = await handler(new Request('http://x/api'))
    expect(api.headers.get('etag')).toBe(etag('{"ok":true}'))
  })

  test('no ETag for no-store, errors, POST, or streamed bodies', async () => {
    expect(
      (await handler(new Request('http://x/private', { headers: html }))).headers.get('etag'),
    ).toBeNull()
    expect(
      (await handler(new Request('http://x/nope', { headers: html }))).headers.get('etag'),
    ).toBeNull()
    expect(
      (await handler(new Request('http://x/api', { method: 'POST' }))).headers.get('etag'),
    ).toBeNull()
    expect((await handler(new Request('http://x/stream'))).headers.get('etag')).toBeNull()
  })

  test('HEAD: same status and headers, never a body (streams are cancelled)', async () => {
    const head = await handler(new Request('http://x/', { method: 'HEAD', headers: html }))
    expect(head.status).toBe(200)
    expect(head.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(head.headers.get('etag')).toMatch(/^W\//)
    expect(head.body).toBeNull()
    const stream = await handler(new Request('http://x/stream', { method: 'HEAD' }))
    expect(stream.body).toBeNull()
  })

  test('etag is stable and sensitive to content', () => {
    expect(etag('abc')).toBe(etag('abc'))
    expect(etag('abc')).not.toBe(etag('abd'))
    expect(etag('')).toMatch(/^W\/"0-/)
  })
})

describe('hooks: handle', () => {
  test('sets locals, wraps the response, and runs for every request', async () => {
    const seen: string[] = []
    const handle: Handle = async ({ ctx, resolve }) => {
      seen.push(ctx.url.pathname)
      ctx.locals.user = ctx.request.headers.get('x-user') ?? 'anon'
      const res = await resolve(ctx)
      res.headers.set('x-frame-options', 'DENY')
      return res
    }
    const handler = createHandler({ routes, manifest, hooks: { handle } })
    const res = await handler(new Request('http://x/', { headers: { ...html, 'x-user': 'ada' } }))
    expect(await res.text()).toContain('<p>user ada</p>')
    expect(res.headers.get('x-frame-options')).toBe('DENY')
    const missing = await handler(new Request('http://x/missing', { headers: html }))
    expect(missing.status).toBe(404)
    expect(missing.headers.get('x-frame-options')).toBe('DENY')
    expect(seen).toEqual(['/', '/missing'])
  })

  test('can answer early, redirect, or throw HTTP errors', async () => {
    const handle: Handle = ({ ctx, resolve }) => {
      if (ctx.url.pathname === '/api') return new Response('blocked', { status: 429 })
      if (ctx.url.pathname === '/private') throw redirect('/login')
      if (ctx.url.searchParams.has('ban')) throw error(403, 'Banned')
      return resolve(ctx)
    }
    const handler = createHandler({ routes, manifest, hooks: { handle } })
    expect((await handler(new Request('http://x/api'))).status).toBe(429)
    const r = await handler(new Request('http://x/private', { headers: html }))
    expect([r.status, r.headers.get('location')]).toEqual([303, '/login'])
    const banned = await handler(new Request('http://x/?ban', { headers: html }))
    expect(banned.status).toBe(403)
    expect(await banned.text()).toContain('Banned')
    expect((await handler(new Request('http://x/', { headers: html }))).status).toBe(200)
  })
})

describe('app.trailingSlash', () => {
  const slashRoutes: RouteDef[] = [
    {
      id: '/about',
      pattern: '/about',
      layouts: [],
      page: { default: () => new SSRNode('<p>about</p>') as never },
    },
    { id: '/feed.xml', pattern: '/feed.xml', layouts: [], endpoint: { GET: () => json({}) } },
  ]
  const slashed = (trailingSlash?: 'never' | 'always' | 'ignore') =>
    createHandler({
      routes: slashRoutes,
      manifest,
      ...(trailingSlash ? { options: { trailingSlash } } : {}),
    })
  const get = (h: ReturnType<typeof createHandler>, path: string) =>
    h(new Request(`http://x${path}`, { headers: html }))
  const canonical = /<link rel="canonical" href="([^"]*)">/

  test('never (the default): a 308 to the URL without the slash', async () => {
    for (const h of [slashed(), slashed('never')]) {
      const r = await get(h, '/about/?a=1')
      expect([r.status, r.headers.get('location')]).toEqual([308, '/about?a=1'])
      expect((await get(h, '/about')).status).toBe(200)
    }
  })

  test('always: a 308 to the URL with the slash, which serves the page; files stay as they are', async () => {
    const h = slashed('always')
    const r = await get(h, '/about?a=1')
    expect([r.status, r.headers.get('location')]).toEqual([308, '/about/?a=1'])
    const page = await get(h, '/about/')
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('<p>about</p>')
    expect((await get(h, '/feed.xml')).status).toBe(200)
  })

  test('always: `head` is given the address of the page, not of a redirect to it', async () => {
    const seen: string[] = []
    const link = ({ url, path }: { url: URL; path: string }) => {
      seen.push(`${url.href} ${path}`)
      return { links: [{ rel: 'canonical', href: `https://acme.dev${url.pathname}` }] }
    }
    const page = {
      head: link,
      default: ({ url }: { url: URL }) => new SSRNode(`<p>${url.pathname}</p>`) as never,
    }
    const of = (trailingSlash: 'never' | 'always' | 'ignore') =>
      createHandler({
        routes: ['/', '/about'].map((pattern) => ({
          id: pattern,
          pattern,
          layouts: [],
          page: page as never,
        })),
        manifest,
        options: { trailingSlash },
      })
    for (const path of ['/about/?a=1', '/']) await get(of('always'), path)
    const html = await (await get(of('always'), '/about/')).text()
    expect(canonical.exec(html)?.[1]).toBe('https://acme.dev/about/')
    // The page itself sees the path that routes are matched by.
    expect(html).toContain('<p>/about</p>')
    for (const mode of ['never', 'ignore'] as const) await get(of(mode), '/about')
    expect(seen).toEqual([
      'http://x/about/?a=1 /about',
      'http://x/ /',
      'http://x/about/ /about',
      'http://x/about /about',
      'http://x/about /about',
    ])
  })

  test('ignore: both URLs serve the page, whose canonical link has no slash', async () => {
    const h = slashed('ignore')
    for (const path of ['/about', '/about/']) {
      const r = await get(h, `${path}?a=1`)
      expect(r.status).toBe(200)
      expect(canonical.exec(await r.text())?.[1]).toBe('http://x/about?a=1')
    }
    // The other modes name no canonical link of their own.
    expect(canonical.test(await (await get(slashed('always'), '/about/')).text())).toBe(false)
  })

  test('`app.site`: each page names its address there, unless it names one itself (RFC 0054)', async () => {
    const own = { links: [{ rel: 'canonical', href: 'https://other.dev/' }] }
    const page = (head: HeadData = {}) => ({
      head,
      default: () => new SSRNode('<p>x</p>') as never,
    })
    const failing = { default: () => notFound() }
    const of = (trailingSlash: 'never' | 'always' | 'ignore') =>
      createHandler({
        routes: [
          { id: '/', pattern: '/', layouts: [], page: page() },
          { id: '/about', pattern: '/about', layouts: [], page: page() },
          { id: '/own', pattern: '/own', layouts: [], page: page(own) },
          { id: '/gone', pattern: '/gone', layouts: [], page: failing as never },
        ],
        manifest,
        options: { trailingSlash, site: 'https://acme.dev' },
      })
    for (const [mode, end] of [
      ['never', ''],
      ['always', '/'],
      ['ignore', ''],
    ] as const) {
      const named = async (path: string, platform?: object): Promise<string | undefined> => {
        const request = new Request(`http://x${path}`, { headers: html })
        return canonical.exec(await (await of(mode)(request, platform)).text())?.[1]
      }
      expect(await named('/')).toBe('https://acme.dev/')
      expect(await named(`/about${end}?a=1&b=2`)).toBe(`https://acme.dev/about${end}?a=1&amp;b=2`)
      expect(await named(`/about${end}`, { prerender: true })).toBe(`https://acme.dev/about${end}`)
      expect(await named(`/own${end}`)).toBe('https://other.dev/')
      for (const missing of ['/gone', '/none']) expect(await named(missing + end)).toBeUndefined()
    }
  })
})

describe('cross-site form submissions (CSRF)', () => {
  const posted: string[] = []
  const csrfRoutes: RouteDef[] = [
    {
      id: '/form',
      pattern: '/form',
      layouts: [],
      page: {
        default: () => new SSRNode('<p>form</p>') as never,
        action: () => {
          posted.push('action')
          return redirect('/form')
        },
      },
    },
    {
      id: '/api/delete',
      pattern: '/api/delete',
      layouts: [],
      endpoint: {
        POST: () => {
          posted.push('endpoint')
          return json({ ok: true })
        },
      },
    },
  ]
  const handler = createHandler({
    routes: csrfRoutes,
    manifest,
    options: { trustedOrigins: ['https://pay.example'] },
  })
  const post = (path: string, headers: Record<string, string>) =>
    handler(new Request(`http://x${path}`, { method: 'POST', headers, body: 'a=1' }))
  const form = { 'content-type': 'application/x-www-form-urlencoded' }

  test('forms from other sites are refused, for actions and endpoints alike', async () => {
    for (const path of ['/form', '/api/delete']) {
      expect((await post(path, { ...form, origin: 'https://evil.example' })).status).toBe(403)
      expect((await post(path, { ...form, origin: 'null' })).status).toBe(403)
      expect((await post(path, { ...form, 'sec-fetch-site': 'cross-site' })).status).toBe(403)
      expect(
        (await post(path, { 'content-type': 'text/plain', origin: 'https://evil.example' })).status,
      ).toBe(403)
      expect(
        (
          await post(path, {
            'content-type': 'multipart/form-data; boundary=x',
            origin: 'https://evil.example',
          })
        ).status,
      ).toBe(403)
    }
    expect(posted).toEqual([])
  })

  test('what a form can send is told by its type, however that is written', async () => {
    const refused = async (type: string | undefined): Promise<boolean> => {
      const request = new Request('http://x/api/delete', {
        method: 'POST',
        headers: { origin: 'https://evil.example' },
        body: new Uint8Array([1]),
      })
      if (type !== undefined) request.headers.set('content-type', type)
      return (await handler(request)).status === 403
    }
    expect(await refused(undefined)).toBe(true)
    const names = [
      'application/x-www-form-urlencoded',
      'multipart/form-data',
      'text/plain',
      'application/json',
      'text/plainer',
      'x-text/plain',
      'text/html',
      '',
    ]
    const ways = [
      (t: string) => t,
      (t: string) => t.toUpperCase(),
      (t: string) => `${t};charset=utf-8`,
      (t: string) => `${t} \t; charset=utf-8`,
      (t: string) => `${t};`,
      (t: string) => `${t}, application/json`,
      (t: string) => `application/json; a="${t}"`,
    ]
    for (const name of names)
      for (const way of ways) {
        const type = way(name)
        const bare = type.split(';')[0]?.trim().toLowerCase() ?? ''
        expect([type, await refused(type)]).toEqual([
          type,
          names.slice(0, 3).includes(bare) || bare === '',
        ])
      }
    posted.length = 0
  })

  test('same site, trusted origins, JSON APIs and server-to-server calls go through', async () => {
    expect((await post('/form', { ...form, origin: 'http://x' })).status).toBe(303)
    expect((await post('/form', { ...form, 'sec-fetch-site': 'same-origin' })).status).toBe(303)
    expect((await post('/form', { ...form, origin: 'https://pay.example' })).status).toBe(303)
    // JSON from another origin needs CORS approval from the browser anyway.
    expect(
      (
        await post('/api/delete', {
          'content-type': 'application/json',
          origin: 'https://evil.example',
        })
      ).status,
    ).toBe(200)
    // Webhooks and curl send neither Origin nor Sec-Fetch-Site.
    expect((await post('/api/delete', form)).status).toBe(200)
    expect(posted).toEqual(['action', 'action', 'action', 'endpoint', 'endpoint'])
  })

  test('a browser that says where the page is from is believed, whatever address the server sees', async () => {
    const told: string[] = []
    const warn = console.warn
    console.warn = (line: string) => void told.push(line)
    const status = async (origin: string, site?: string, path = '/form') =>
      (await post(path, { ...form, origin, ...(site ? { 'sec-fetch-site': site } : {}) })).status
    try {
      // A proxy that ends HTTPS, and `Referrer-Policy: no-referrer` on the page.
      for (const origin of ['https://x', 'null']) {
        expect(await status(origin, 'same-origin')).toBe(303)
        expect(await status(origin, 'same-origin', '/api/delete')).toBe(200)
        expect(await status(origin)).toBe(403)
      }
      expect(await status('null', 'cross-site')).toBe(403)
      expect(await status('http://x', 'cross-site')).toBe(403)
      expect(await status('http://shop.x', 'same-site')).toBe(403)
      expect(await status('https://pay.example', 'cross-site')).toBe(303)
    } finally {
      console.warn = warn
    }
    expect(told).toHaveLength(1)
    expect(told[0]).toContain('the browser is at https://x and this server sees http://x')
    expect(told[0]).toContain('server.trustProxy')
  })

  test('`app.csrf: false` lets every site post, to actions and endpoints alike', async () => {
    const open = createHandler({ routes: csrfRoutes, manifest, options: { csrf: false } })
    posted.length = 0
    const cross = { ...form, origin: 'https://evil.example' }
    expect(
      (await open(new Request('http://x/form', { method: 'POST', headers: cross, body: 'a=1' })))
        .status,
    ).toBe(303)
    const endpoint = await open(
      new Request('http://x/api/delete', {
        method: 'POST',
        headers: { ...form, 'sec-fetch-site': 'cross-site' },
        body: 'a=1',
      }),
    )
    expect(endpoint.status).toBe(200)
    expect(posted).toEqual(['action', 'endpoint'])
  })
})

test('a page and an endpoint at one URL vary on Accept', async () => {
  const handler = createHandler({
    routes: [
      {
        id: '/news',
        pattern: '/news',
        layouts: [],
        page: { revalidate: 60, default: () => new SSRNode('<p>news</p>') as never },
        endpoint: { GET: () => json({ n: 1 }) },
      },
      {
        id: '/solo',
        pattern: '/solo',
        layouts: [],
        page: { default: () => new SSRNode('<p>solo</p>') as never },
      },
    ],
    manifest,
  })
  const get = (path: string, accept: string) =>
    handler(new Request(`http://site.example${path}`, { headers: { accept } }))
  for (const state of ['MISS', 'HIT']) {
    const page = await get('/news', 'text/html')
    expect(page.headers.get('x-fyrqo-cache')).toBe(state)
    expect(page.headers.get('vary')).toContain('Accept')
  }
  const api = await get('/news', 'application/json')
  expect(await api.json()).toEqual({ n: 1 })
  expect(api.headers.get('vary')).toBe('Accept')
  expect((await get('/solo', 'text/html')).headers.get('vary') ?? '').not.toContain('Accept')
})
