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
