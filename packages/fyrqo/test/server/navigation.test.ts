import { describe, expect, test } from 'bun:test'
import type { PageModule } from '#router'
import { SocketShim } from '../../src/serve/websocket.ts'
import type { AppOptions } from '../../src/server/app-types.ts'
import { createHandler, redirect } from '../../src/server/index.ts'

const page: PageModule = { default: () => 'hello' as never }
const get = (path: string): Request =>
  new Request(`http://localhost${path}`, { headers: { accept: 'text/html' } })
const manifest = {
  islands: {},
  loader: '',
  router: '/_fyrqo/fyrqo-router-x.js',
  build: 'b42',
  loading: '/_fyrqo/loading-y.json',
}

describe('navigation modes in the document', () => {
  test('client mode: router script, settings meta, outlet; no speculation rules', async () => {
    const handler = createHandler({
      routes: [{ id: '/', pattern: '/', page, layouts: [] }],
      manifest,
      options: { navigation: { mode: 'client', prefetch: 'viewport', showAfter: 80 } },
    })
    const html = await (await handler(get('/'))).text()
    expect(html).toContain('<script type="module" src="/_fyrqo/fyrqo-router-x.js"></script>')
    expect(html).toContain(
      '<meta name="fyrqo-nav" content="{&quot;prefetch&quot;:&quot;viewport&quot;,&quot;showAfter&quot;:80,&quot;build&quot;:&quot;b42&quot;,&quot;loading&quot;:&quot;/_fyrqo/loading-y.json&quot;}">',
    )
    expect(html).toContain('<fyrqo-outlet>hello</fyrqo-outlet>')
    expect(html).toContain('fyrqo-outlet{display:contents}')
    expect(html).not.toContain('speculationrules')
  })

  test('a page under its own policy rules gets its own build marker: the router loads it as a document', async () => {
    const handler = createHandler({
      routes: ['/', '/admin/users', '/docs/a'].map((p) => ({
        id: p,
        pattern: p,
        page,
        layouts: [],
      })),
      manifest,
      options: {
        navigation: 'client',
        headers: [
          { path: '/*', set: { 'Content-Security-Policy': "default-src 'self'" } },
          { path: '/admin/*', set: { 'Content-Security-Policy': "default-src 'none'" } },
          { path: '/docs/*', set: { 'X-Robots-Tag': 'noindex' } },
          { path: '/admin/users', remove: ['Permissions-Policy'] },
        ],
      },
    })
    const build = async (path: string) =>
      /&quot;build&quot;:&quot;([^&]*)&quot;/.exec(await (await handler(get(path))).text())?.[1]
    // `/*` applies everywhere and other headers aren't policies: the plain build.
    expect(await build('/')).toBe('b42')
    expect(await build('/docs/a')).toBe('b42')
    expect(await build('/admin/users')).toBe('b42#1,3')
  })

  test('document mode (default) is unchanged: prerendering, no router, no outlet', async () => {
    const handler = createHandler({
      routes: [{ id: '/', pattern: '/', page, layouts: [] }],
      manifest,
    })
    const html = await (await handler(get('/'))).text()
    expect(html).toContain('speculationrules')
    expect(html).not.toContain('fyrqo-router')
    expect(html).not.toContain('fyrqo-outlet')
    const short = createHandler({
      routes: [{ id: '/', pattern: '/', page, layouts: [] }],
      manifest,
      options: { navigation: 'client' },
    })
    expect(await (await short(get('/'))).text()).toContain(
      'content="{&quot;build&quot;:&quot;b42&quot;',
    )
  })
})

describe('the answer to a change lets go of the pages the browser made ahead', () => {
  const AHEAD = '"prefetchCache", "prerenderCache"'
  const routes = [
    { id: '/', pattern: '/', page, layouts: [] },
    {
      id: '/api/votes',
      pattern: '/api/votes',
      layouts: [],
      endpoint: {
        idempotent: {},
        GET: () => new Response('1'),
        POST: () => new Response('2'),
        PUT: () => new Response(null, { status: 303, headers: { location: '/' } }),
        PATCH: () => new Response('no', { status: 422 }),
        DELETE: () => new Response(null, { headers: { 'clear-site-data': '"cookies"' } }),
      },
    },
  ]
  const answers = async (options: AppOptions, own = routes): Promise<(string | null)[]> => {
    const handler = createHandler({ routes: own, manifest, options })
    const cleared: (string | null)[] = []
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      const request = new Request('http://localhost/api/votes', { method })
      cleared.push((await handler(request)).headers.get('clear-site-data'))
    }
    return cleared
  }

  test('when it worked, and beside what the app clears itself', async () => {
    expect(await answers({})).toEqual([null, AHEAD, AHEAD, null, `"cookies", ${AHEAD}`])
  })

  test('also when a repeated request gets the first answer again', async () => {
    const handler = createHandler({ routes, manifest })
    const headers = { 'idempotency-key': 'k1' }
    for (const replayed of [null, 'true']) {
      const again = await handler(
        new Request('http://localhost/api/votes', { method: 'POST', headers }),
      )
      expect(again.headers.get('idempotency-replayed')).toBe(replayed)
      expect(again.headers.get('clear-site-data')).toBe(AHEAD)
    }
  })

  test('only where the browser makes pages ahead', async () => {
    const nothing = [null, null, null, null, '"cookies"']
    expect(await answers({ prerender: false })).toEqual(nothing)
    expect(await answers({ navigation: 'client' })).toEqual(nothing)
    expect(await answers({ dev: true })).toEqual(nothing)
    expect(await answers({}, routes.slice(1))).toEqual(nothing)
  })
})

test('a form that reaches the other site in two steps is handed over at the second', async () => {
  const handler = createHandler({
    manifest,
    routes: [
      {
        id: '/order',
        pattern: '/order',
        layouts: [],
        page: { default: () => null as never, action: () => redirect('/api/pay') },
      },
      {
        id: '/api/pay',
        pattern: '/api/pay',
        layouts: [],
        endpoint: { GET: () => redirect('https://pay.example/order') },
      },
      {
        id: '/api/moved',
        pattern: '/api/moved',
        layouts: [],
        endpoint: {
          GET: () => redirect('https://pay.example/order', 307),
          POST: () => redirect('https://pay.example/order', 307),
        },
      },
    ],
  })
  const router = { 'x-fyrqo-nav': '1', accept: 'text/html' }
  const form = { ...router, 'idempotency-key': '"one"' }
  const ask = async (method: string, path: string, headers: Record<string, string>) => {
    const res = await handler(new Request(`https://shop.example${path}`, { method, headers }))
    return [res.status, res.headers.get('location'), res.headers.get('x-fyrqo-nav')]
  }
  expect(await ask('POST', '/order', form)).toEqual([303, '/api/pay', null])
  // The browser follows with the headers of the form.
  const there = 'https://pay.example/order'
  expect(await ask('GET', '/api/pay', form)).toEqual([204, there, 'redirect'])
  // After a link the router opens the address when its own request fails.
  expect(await ask('GET', '/api/pay', router)).toEqual([303, there, null])
  // One that repeats the request: a `GET` can go on as a visit, a post would lose its fields.
  expect(await ask('GET', '/api/moved', form)).toEqual([204, there, 'redirect'])
  expect(await ask('POST', '/api/moved', form)).toEqual([307, there, null])
})

test('no cache keeps an answer that only the client router understands, whatever the config says of the address', async () => {
  const handler = createHandler({
    manifest,
    routes: [
      {
        id: '/api/pay',
        pattern: '/api/pay',
        layouts: [],
        endpoint: { GET: () => redirect('https://pay.example/order') },
      },
    ],
    options: { headers: [{ path: '/api/*', set: { 'CDN-Cache-Control': 'max-age=300' } }] },
  })
  const ask = async (sent: Record<string, string>): Promise<unknown[]> => {
    const res = await handler(new Request('http://localhost/api/pay', { headers: sent }))
    return [res.status, res.headers.get('cache-control'), res.headers.get('cdn-cache-control')]
  }
  const form = { 'x-fyrqo-nav': '1', accept: 'text/html', 'idempotency-key': '"one"' }
  expect(await ask(form)).toEqual([204, 'private, no-store', null])
  expect((await ask({})).slice(1)).toEqual([null, 'max-age=300'])
})

test('an opened WebSocket goes out without a look at its request: Deno gives nobody its headers by then', async () => {
  const handler = createHandler({
    manifest,
    routes: [],
    channels: { box: { echo: (_: unknown, data: unknown) => data } },
  })
  const request = new Request('http://localhost/_fyrqo/ch/box', {
    headers: { connection: 'Upgrade', upgrade: 'websocket' },
  })
  const opened = await handler(request, {
    upgradeWebSocket: () => {
      Object.defineProperty(request, 'headers', {
        get: () => {
          throw new TypeError('Request closed')
        },
      })
      return { socket: new SocketShim(), response: new Response(null, { status: 101 }) }
    },
  })
  expect(opened.status).toBe(101)
})

test('only a navigation POST hands an external redirect to the browser, preserving cookies', async () => {
  const handler = createHandler({
    manifest,
    routes: [
      {
        id: '/',
        pattern: '/',
        layouts: [],
        endpoint: {
          POST: () =>
            new Response(null, {
              status: 303,
              headers: { location: 'https://pay.example/order', 'set-cookie': 'cart=ok' },
            }),
        },
      },
    ],
  })
  for (const nav of ['0', '1']) {
    const res = await handler(
      new Request('https://app.example/', { method: 'POST', headers: { 'x-fyrqo-nav': nav } }),
    )
    expect(res.status).toBe(nav === '1' ? 204 : 303)
    expect(res.headers.get('location')).toBe('https://pay.example/order')
    expect(res.headers.get('x-fyrqo-nav')).toBe(nav === '1' ? 'redirect' : null)
    expect(res.headers.get('set-cookie')).toContain('cart=ok')
  }
})
