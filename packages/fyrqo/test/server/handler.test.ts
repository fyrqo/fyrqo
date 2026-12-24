import { afterAll, describe, expect, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { compile } from '#compiler'
import type { JSX } from '#core'
import type { LayoutModule, PageModule } from '#router'
import { document } from '../../src/server/document.ts'
import type { App } from '../../src/server/index.ts'
import { createHandler, error, inlineScriptBodies, json, redirect } from '../../src/server/index.ts'
import {
  c,
  esc,
  type IslandUse,
  raw,
  SSRNode,
  ssrAttr,
  ssrSpread,
} from '../../src/server/runtime.ts'

let seq = 0
const out = join(import.meta.dir, '.compiled')
afterAll(() => rmSync(out, { recursive: true, force: true }))

async function load<T>(source: string, id = 'src/test.tsx'): Promise<T> {
  const { code } = compile(source, 'test.tsx', {
    mode: 'ssr',
    id,
    domRuntime: '#dom',
    ssrRuntime: '#server/runtime',
  })
  const file = join(out, `m${seq++}.ts`)
  await Bun.write(file, code)
  return import(file) as Promise<T>
}

const manifest = {
  islands: { 'src/counter.tsx': '/_fyrqo/counter-abc.js' },
  loader: 'LOADER()',
  css: { inline: 'body{margin:0}' },
}
const get = (path: string, init?: RequestInit): Request =>
  new Request(`http://localhost${path}`, { headers: { accept: 'text/html' }, ...init })
/** `security: { contentTypeOptions: 'nosniff' }` as the build resolves it: no security header is sent unasked. */
const NOSNIFF = [{ path: '/*', set: { 'X-Content-Type-Options': 'nosniff' }, remove: [] }]

describe('ssr runtime', () => {
  test('escapes values and attributes', () => {
    expect(esc(['<a>', 1, null, false, () => '&'])).toBe('&lt;a&gt;1&amp;')
    expect(ssrAttr('class', { a: true, b: false })).toBe(' class="a"')
    expect(ssrAttr('style', { marginTop: '1px', color: null })).toBe(' style="margin-top:1px"')
    expect(ssrAttr('title', '"q"')).toBe(' title="&quot;q&quot;"')
    expect(ssrAttr('hidden', true)).toBe(' hidden')
    expect(ssrAttr('aria-pressed', false)).toBe(' aria-pressed="false"')
    expect(ssrAttr('aria-expanded', true)).toBe(' aria-expanded="true"')
    expect(ssrAttr('aria-current', undefined)).toBe('')
    expect(ssrAttr('controller', { state: {} })).toBe('')
    // A custom element outside an island gets its data from the HTML: the browser sets no property there.
    expect(ssrAttr('labels', ['"a"', 1], true)).toBe(' labels="[&quot;\\&quot;a\\&quot;&quot;,1]"')
    expect(ssrSpread({ first: new Date(0), row: { id: 1 }, class: { on: true } }, 'x-row')).toBe(
      ' row="{&quot;id&quot;:1}" class="on"',
    )
    const row = Object.assign(Object.create(null), { at: new Date(0), tags: new Map(), run() {} })
    expect(ssrAttr('row', row, true).split('&quot;').join("'")).toBe(
      ` row="{'at':'1970-01-01T00:00:00.000Z','tags':{}}"`,
    )
    for (const none of [{ cents: 1n }, { toJSON() {} }, new Map([[1, 2]]), new URL('a:b')])
      expect(ssrAttr('total', none, true)).toBe('')
    expect(ssrAttr('hidden', false)).toBe('')
    expect(ssrSpread({ id: 'x', onClick: () => {}, children: 'c', className: 'k' })).toBe(
      ' id="x" class="k"',
    )
    // Props from data: an `onclick` string and names that would end the tag are not attributes.
    expect(
      ssrSpread({
        title: 't',
        onclick: 'alert(1)',
        OnMouseOver: 'x',
        '"><script>': 1,
        'a b': 1,
        '': 1,
        on: 'y',
      }),
    ).toBe(' title="t" on="y"')
    expect(raw('<b>')).toBe('<b>')
    expect(raw(null)).toBe('')
    expect(`${new SSRNode('<i>')}`).toBe('<i>')
    expect(c((p: { n: number }) => p.n + 1, { n: 1 })).toBe(2)
  })
})

test('static hints require two distinct active roots, obey the raw cap and retain integrity', () => {
  const extra = {
    '/first.js': { '/big.js': 24, '/shared.js': 16, '/tail.js': 4, '/deferred.js': 1 },
    '/router.js': { '/big.js': 24, '/shared.js': 16, '/tail.js': 4 },
    '/later.js': { '/deferred.js': 1 },
  }
  function render(
    sharedPreloadBytes: number,
    preload = true,
    navigation: 'client' | 'document' = 'client',
  ) {
    const app: App = {
      manifest: {
        islands: {},
        loader: '',
        router: '/router.js',
        sharedImports: extra,
        integrity: { '/shared.js': 'sha384-ABC' },
      },
      routes: [],
      options: { navigation, islands: { preload, sharedPreloadBytes } },
    }
    const first: IslandUse = { id: 'first', strategy: 'load', url: '/first.js', catalog: '/en.js' }
    return document(
      app,
      {},
      '',
      [
        first,
        first,
        { id: 'lazy', strategy: 'visible', url: '/later.js' },
        { id: 'idle', strategy: 'idle', url: '/later.js' },
        { id: 'click', strategy: 'interaction', url: '/later.js' },
      ],
      null,
      undefined,
      '/',
      undefined,
      undefined,
    )
  }
  const initial =
    '<link rel="modulepreload" href="/first.js"><link rel="modulepreload" href="/en.js">'
  const shared = '<link rel="modulepreload" href="/shared.js" integrity="sha384-ABC">'
  expect(render(16)).toContain(initial + shared)
  expect(render(16).match(/modulepreload/g)).toHaveLength(3)
  expect(render(4)).toContain('href="/tail.js"')
  expect(render(100)).not.toContain('href="/deferred.js"')
  expect(render(0)).not.toContain(shared)
  expect(render(16, false)).not.toContain('modulepreload')
  expect(render(16, true, 'document')).not.toContain(shared)
})

describe('handler', () => {
  test('renders a static page with layout, head and zero JS', async () => {
    const page = await load<PageModule>(`
      export const head = { title: 'Home', description: 'Fast' }
      export const loader = () => ({ name: '<World>' })
      export default function Page(props: { data: { name: string } }) {
        return <h1 class="t">Hello {props.data.name}</h1>
      }`)
    const layout = await load<LayoutModule>(`
      export default function Layout(props: { children: unknown }) {
        return <main>{props.children}</main>
      }`)
    const app: App = { routes: [{ id: '/', pattern: '/', page, layouts: [layout] }], manifest }
    const res = await createHandler(app)(get('/'))
    const html = await res.text()
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/html')
    // No security header and no `ETag` unless the app asks (RFC 0031).
    expect(res.headers.get('x-content-type-options')).toBeNull()
    expect(res.headers.get('referrer-policy')).toBeNull()
    expect(res.headers.get('etag')).toBeNull()
    expect(html).toContain('<title>Home</title>')
    expect(html).toContain('<meta name="description" content="Fast">')
    expect(html).toContain('<main><h1 class="t">Hello &lt;World&gt;</h1></main>')
    expect(html).toContain('body{margin:0}')
    expect(html).toContain('speculationrules')
    expect(html).not.toContain('<script type="module">')
  })

  test('wraps islands and injects the loader only when used', async () => {
    const counter = await load<{ Counter: (p: { start: number }) => JSX.Element }>(
      `import { signal } from 'fyrqo'
       export function Counter(props: { start: number }) {
         const n = signal(props.start)
         return <button onClick={() => n.value++}>{n.value}</button>
       }`,
      'src/counter.tsx',
    )
    const page: PageModule = {
      default: () => counter.Counter({ start: 5, 'client:idle': true } as { start: number }),
    }
    const html = await (
      await createHandler({ routes: [{ id: '/', pattern: '/', page, layouts: [] }], manifest })(
        get('/'),
      )
    ).text()
    expect(html).toContain(
      '<fyrqo-island data-c="/_fyrqo/counter-abc.js" data-e="Counter" data-p="{&quot;start&quot;:5}" data-s="idle"><button><!--[-->5<!--]--></button></fyrqo-island>',
    )
    expect(html).toContain('<script type="module">LOADER()</script>')
    expect(html).toContain('fyrqo-island{display:contents}')
  })

  test('a page that is an island comes to life at load', async () => {
    const mod = await load<{ default: (p: { data: { n: number } }) => JSX.Element }>(
      `import { signal } from 'fyrqo'
       export default function Page(props: { data: { n: number } }) {
         const n = signal(props.data.n)
         return <button onClick={() => n.value++}>{n.value}</button>
       }`,
      'src/routes/+page.tsx',
    )
    const page: PageModule = {
      default: mod.default as PageModule['default'],
      loader: () => ({ n: 3 }),
    }
    const html = await (
      await createHandler({
        routes: [{ id: '/', pattern: '/', page, layouts: [] }],
        manifest: { ...manifest, islands: { 'src/routes/+page.tsx': '/_fyrqo/page-abc.js' } },
      })(get('/'))
    ).text()
    expect(html).toMatch(
      /<fyrqo-island [^>]*data-s="load"[^>]*><button><!--\[-->3<!--\]--><\/button><\/fyrqo-island>/,
    )
    expect(html).not.toContain('client:load')
  })

  test('security.sri: the import map before any module, integrity on the build files', async () => {
    const mod = await load<{ default: () => JSX.Element }>(
      `import { signal } from 'fyrqo'
       export default function Page() {
         const n = signal(1)
         return <button onClick={() => n.value++}>{n.value}</button>
       }`,
      'src/routes/+page.tsx',
    )
    const importMap = '{"integrity":{"/_fyrqo/page-abc.js":"sha384-AAA"}}'
    const sriManifest = {
      ...manifest,
      css: { href: '/_fyrqo/app.css' },
      islands: { 'src/routes/+page.tsx': '/_fyrqo/page-abc.js' },
      integrity: { '/_fyrqo/page-abc.js': 'sha384-AAA', '/_fyrqo/app.css': 'sha384-BBB' },
      importMap,
    }
    const handle = createHandler({
      routes: [
        {
          id: '/',
          pattern: '/',
          page: { default: mod.default as PageModule['default'] },
          layouts: [],
        },
        { id: '/plain', pattern: '/plain', page: { default: () => 'text' }, layouts: [] },
      ],
      manifest: sriManifest,
    })
    const html = await (await handle(get('/'))).text()
    const map = `<script type="importmap">${importMap}</script>`
    expect(html.indexOf(map)).toBeGreaterThan(0)
    expect(html.indexOf(map)).toBeLessThan(html.indexOf('modulepreload'))
    expect(html).toContain(
      '<link rel="modulepreload" href="/_fyrqo/page-abc.js" integrity="sha384-AAA">',
    )
    expect(html).toContain('<link rel="stylesheet" href="/_fyrqo/app.css" integrity="sha384-BBB">')
    const plain = await (await handle(get('/plain'))).text()
    expect(plain).not.toContain('importmap')
    // The CSP lists the import map's hash with the other inline scripts.
    expect(inlineScriptBodies(sriManifest)).toContain(importMap)
  })

  test('css.split: a page links the shared sheet, then its own (inlined or linked), with its fonts', async () => {
    const page = (text: string): PageModule => ({ default: () => text })
    const handle = createHandler({
      routes: [
        { id: '/', pattern: '/', page: page('home'), layouts: [] },
        { id: 'docs', pattern: '/docs', page: page('docs'), layouts: [] },
        { id: 'blog/[slug]', pattern: '/blog/[slug]', page: page('post'), layouts: [] },
      ],
      manifest: {
        ...manifest,
        css: { href: '/_fyrqo/shared.css' },
        fonts: ['/_fyrqo/a-1.woff2'],
        routeCss: {
          '/docs': {
            layouts: [{ href: '/_fyrqo/group.css' }, { inline: '.group{margin:0}</STYLE>' }],
            css: { href: '/_fyrqo/docs.css' },
            fonts: ['/_fyrqo/a-2.woff2'],
          },
          '/blog/[slug]': { css: { inline: '.post{margin:0}</style>' }, fonts: [] },
        },
        integrity: { '/_fyrqo/docs.css': 'sha384-DOCS', '/_fyrqo/group.css': 'sha384-GROUP' },
      },
    })
    const font = (n: number): string =>
      `<link rel="preload" href="/_fyrqo/a-${n}.woff2" as="font" type="font/woff2" crossorigin="">`
    const shared = '<link rel="stylesheet" href="/_fyrqo/shared.css">'
    // Shared only.
    const home = await (await handle(get('/'))).text()
    expect(home).toContain(`${font(1)}${shared}<`)
    expect(home).not.toContain('docs.css')
    expect(home).not.toContain('.post')
    // Its own sheet after the shared one, its fonts after the shared ones, with its integrity.
    const docs = await (await handle(get('/docs'))).text()
    expect(docs).toContain(
      `${font(1)}${font(2)}${shared}<link rel="stylesheet" href="/_fyrqo/group.css" integrity="sha384-GROUP"><style>.group{margin:0}<\\/style></style><link rel="stylesheet" href="/_fyrqo/docs.css" integrity="sha384-DOCS">`,
    )
    // Inlined by the route's pattern, after the shared sheet, its text unable to close the element.
    const post = await (await handle(get('/blog/hello'))).text()
    expect(post).toContain(`${shared}<style>.post{margin:0}<\\/style></style>`)
  })

  test('routes params, endpoints, actions, redirects and errors', async () => {
    const page: PageModule = {
      default: (p) =>
        `slug=${(p as unknown as { params: { slug: string } }).params.slug} form=${JSON.stringify((p as { form?: unknown }).form ?? null)}`,
      action: async ({ request }) => {
        const body = await request.formData()
        if (body.get('go')) throw redirect('/done')
        return { saved: body.get('name') }
      },
    }
    const app: App = {
      manifest,
      routes: [
        { id: 'blog/[slug]', pattern: '/blog/[slug]', page, layouts: [] },
        { id: 'api', pattern: '/api', layouts: [], endpoint: { GET: () => json({ ok: true }) } },
        {
          id: 'boom',
          pattern: '/boom',
          layouts: [],
          page: {
            default: () => '',
            loader: () => {
              throw error(418, 'teapot')
            },
          },
        },
      ],
    }
    const handle = createHandler(app)
    expect(await (await handle(get('/blog/x'))).text()).toContain('slug=x form=null')
    const form = new FormData()
    form.set('name', 'ada')
    const posted = await handle(
      new Request('http://localhost/blog/x', { method: 'POST', body: form }),
    )
    expect(await posted.text()).toContain('slug=x form={&quot;saved&quot;:&quot;ada&quot;}')
    const go = new FormData()
    go.set('go', '1')
    const redirected = await handle(
      new Request('http://localhost/blog/x', { method: 'POST', body: go }),
    )
    expect(redirected.status).toBe(303)
    expect(redirected.headers.get('location')).toBe('/done')
    const csrf = await handle(
      new Request('http://localhost/blog/x', {
        method: 'POST',
        body: form,
        headers: { origin: 'http://evil.test' },
      }),
    )
    expect(csrf.status).toBe(403)
    expect(await (await handle(new Request('http://localhost/api'))).json()).toEqual({ ok: true })
    expect((await handle(new Request('http://localhost/api', { method: 'DELETE' }))).status).toBe(
      405,
    )
    expect((await handle(get('/boom'))).status).toBe(418)
    expect((await handle(get('/missing'))).status).toBe(404)
    const slash = await handle(get('/blog/x/?a=1'))
    expect(slash.status).toBe(308)
    expect(slash.headers.get('location')).toBe('/blog/x?a=1')
  })

  test('an endpoint answers the methods it has handlers for, whatever else its module exports', async () => {
    const endpoint = {
      GET: () => json('ok'),
      guard: () => true,
      priceFor: () => json({ cost: 1 }),
    }
    const handle = createHandler({
      manifest,
      routes: [{ id: 'api', pattern: '/api', layouts: [], endpoint }],
    })
    const ask = (method: string) => {
      const request = new Request('http://localhost/api', { method })
      // Bun 1.4 makes a `GET` of a method it does not know.
      Object.defineProperty(request, 'method', { value: method })
      return handle(request)
    }
    expect([(await ask('GET')).status, (await ask('HEAD')).status]).toEqual([200, 200])
    for (const method of ['POST', 'guard', 'priceFor']) {
      const r = await ask(method)
      expect([method, r.status, r.headers.get('allow')]).toEqual([method, 405, 'GET'])
    }
  })

  test('redirect() escapes what is outside ASCII, and leaves an escaped address alone', () => {
    const to = (location: string) => redirect(location).headers.get('location')
    expect(to('/日本?q=café&r=%2F#😀')).toBe('/%E6%97%A5%E6%9C%AC?q=caf%C3%A9&r=%2F#%F0%9F%98%80')
    expect(to('https://example.com/a?b=c d')).toBe('https://example.com/a?b=c d')
    expect(() => redirect('/a\nb')).toThrow(TypeError)
  })

  test('the trailing-slash redirect is a path on this site, never protocol-relative', async () => {
    const handle = createHandler({ routes: [], manifest })
    for (const [path, to] of [
      ['//evil.example/a/', '/evil.example/a'],
      ['/\\evil.example/a/', '/evil.example/a'],
      ['///', '/'],
    ] as const) {
      const r = await handle(get(path))
      expect([r.status, r.headers.get('location')]).toEqual([308, to])
    }
  })

  test('preloads the fonts listed in the manifest, before a linked stylesheet', async () => {
    const page: PageModule = { default: () => 'x' }
    const app: App = {
      routes: [{ id: '/', pattern: '/', page, layouts: [] }],
      manifest: {
        islands: {},
        loader: '',
        css: { href: '/_fyrqo/s.css' },
        fonts: ['/_fyrqo/a.woff2'],
      },
    }
    const html = await (await createHandler(app)(get('/'))).text()
    const preload =
      '<link rel="preload" href="/_fyrqo/a.woff2" as="font" type="font/woff2" crossorigin="">'
    expect(html).toContain(preload)
    expect(html.indexOf(preload)).toBeLessThan(html.indexOf('rel="stylesheet"'))
  })

  test('uses a custom 404 page', async () => {
    const notFound: PageModule = { default: () => 'custom missing', head: { title: 'Lost' } }
    const res = await createHandler({ routes: [], manifest, notFound })(get('/x'))
    expect(res.status).toBe(404)
    expect(await res.text()).toContain('custom missing')
  })

  test("headers a hook sets reach an endpoint's answer too, without replacing its own", async () => {
    const handler = createHandler({
      routes: [
        {
          id: '/api/me',
          pattern: '/api/me',
          layouts: [],
          endpoint: {
            GET: () => Response.json({ me: 'ada' }, { headers: { 'cache-control': 'no-store' } }),
          },
        },
      ],
      manifest,
      hooks: {
        handle: ({ ctx, resolve }) => {
          ctx.setHeader('set-cookie', 'session=rotated; HttpOnly')
          ctx.setHeader('cache-control', 'public')
          return resolve(ctx)
        },
      },
    })
    const res = await handler(get('/api/me'))
    expect(res.headers.get('set-cookie')).toBe('session=rotated; HttpOnly')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({ me: 'ada' })
  })

  test('a malformed escape in the path is a 400 with the security headers, not a 500', async () => {
    const page: PageModule = { default: (p) => `post ${(p.params as { slug: string }).slug}` }
    const handler = createHandler({
      routes: [{ id: '/blog/[slug]', pattern: '/blog/[slug]', page, layouts: [] }],
      manifest,
      options: { headers: NOSNIFF },
    })
    const bad = await handler(get('/blog/%E0'))
    expect(bad.status).toBe(400)
    expect(bad.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await (await handler(get('/blog/caf%C3%A9'))).text()).toContain('post café')
  })
})

test('loaders, hooks and channels all see the platform the host passed', async () => {
  const seen: Record<string, unknown> = {}
  const platform = { env: { KV: 'binding' } }
  const handler = createHandler({
    routes: [
      {
        id: '/api',
        pattern: '/api',
        layouts: [],
        endpoint: {
          GET: (ctx) => {
            seen.endpoint = ctx.platform
            return json({})
          },
        },
      },
    ],
    manifest: { islands: {}, loader: '' },
    hooks: {
      handle: ({ ctx, resolve }) => {
        seen.hook = ctx.platform
        return resolve(ctx)
      },
    },
    channels: {
      room: {
        join(conn: { platform: unknown }) {
          seen.channel = conn.platform
        },
      },
    },
  })
  await handler(new Request('http://localhost/api'), platform)
  const sse = await handler(new Request('http://localhost/_fyrqo/ch/room'), platform)
  await sse.body?.cancel()
  expect(seen).toEqual({ hook: platform, endpoint: platform, channel: platform })
})

test('Cloudflare: with the FYRQO_CHANNELS binding, a channel request goes to its room object', async () => {
  const forwarded: { name: unknown; url: string; locals: string | null }[] = []
  const FYRQO_CHANNELS = {
    idFromName: (name: string) => name,
    get: (id: unknown) => ({
      fetch: async (request: Request) => {
        forwarded.push({
          name: id,
          url: request.url,
          locals: request.headers.get('x-fyrqo-channel-locals'),
        })
        return new Response('from the object')
      },
    }),
  }
  const handler = createHandler({
    routes: [],
    manifest: { islands: {}, loader: '' },
    hooks: {
      handle: ({ ctx, resolve }) => {
        ctx.locals.user = 'ann'
        return resolve(ctx)
      },
    },
    channels: { chat: {} },
  })
  const res = await handler(
    new Request('http://localhost/_fyrqo/ch/chat?room=red', {
      // A client can't pass its own locals: the header is replaced.
      headers: { 'x-fyrqo-channel-locals': '{"user":"mallory"}' },
    }),
    { env: { FYRQO_CHANNELS } },
  )
  expect(await res.text()).toBe('from the object')
  expect(forwarded).toEqual([
    {
      name: '["chat","red"]',
      url: 'http://localhost/_fyrqo/ch/chat?room=red',
      locals: '{"user":"ann"}',
    },
  ])
  // Cross-site connections are refused before forwarding. One of the site's own is not, also behind a proxy that hides
  // the address in the browser.
  const from = (headers: Record<string, string>) =>
    handler(new Request('http://localhost/_fyrqo/ch/chat', { headers }), {
      env: { FYRQO_CHANNELS },
    })
  expect((await from({ 'sec-fetch-site': 'cross-site' })).status).toBe(403)
  expect(forwarded).toHaveLength(1)
  const own = await from({ origin: 'https://app.example', 'sec-fetch-site': 'same-origin' })
  expect(await own.text()).toBe('from the object')
})

test('a WebSocket upgrade (101) is never copied: header rules and hook headers are set on it, CORS adds none', async () => {
  // workerd's 101 carries the client socket, and a copy of it would lose it (or throw).
  const upgrade = (): Response =>
    Object.assign(new Response(null, { status: 101 }), { webSocket: {} })
  // A Durable Object stub's response on Workers: its headers cannot change.
  const frozen = new Headers({ upgrade: 'websocket' })
  for (const m of ['set', 'append', 'delete'] as const)
    frozen[m] = () => {
      throw new TypeError('immutable headers')
    }
  const frozenUpgrade = (): Response => {
    const r = upgrade()
    Object.defineProperty(r, 'headers', { value: frozen })
    return r
  }
  let next = upgrade()
  const handler = createHandler({
    routes: [],
    manifest: { islands: {}, loader: '' },
    options: { cors: { origins: ['https://app.example'] }, headers: NOSNIFF },
    hooks: {
      handle: ({ ctx }) => {
        // A header set during the request is copied onto a thrown response, never by rebuilding a 101.
        ctx.setHeader('x-hook', '1')
        throw next
      },
    },
  })
  const request = (): Request =>
    new Request('http://localhost/_fyrqo/ch/chat', {
      headers: { upgrade: 'websocket', origin: 'https://app.example' },
    })
  const mutable = next
  const res = await handler(request())
  expect(res).toBe(mutable)
  expect(res.headers.get('x-hook')).toBe('1')
  expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  // Browsers look at CORS on no WebSocket.
  expect(res.headers.has('access-control-allow-origin') || res.headers.has('vary')).toBe(false)
  next = frozenUpgrade()
  const frozenRes = await handler(request())
  expect(frozenRes).toBe(next)
  expect([...frozenRes.headers]).toEqual([['upgrade', 'websocket']])
})
