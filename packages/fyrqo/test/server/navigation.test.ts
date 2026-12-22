import { describe, expect, test } from 'bun:test'
import type { PageModule } from '#router'
import { createHandler } from '../../src/server/index.ts'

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
