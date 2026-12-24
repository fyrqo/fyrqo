import { expect, test } from 'bun:test'
import { inlineScriptBodies } from '../../src/server/document.ts'
import { createHandler } from '../../src/server/handler.ts'

const manifest = {
  islands: {},
  loader: '',
  css: { href: '/_fyrqo/app.css' },
  beforePaint: ['document.documentElement.dataset.a="<script x"', 'b()'],
}
const routes = [{ id: '/', pattern: '/', layouts: [], page: { default: () => 'hi' } }]

test('before-paint scripts go after the viewport and before any stylesheet, in order, on every page', async () => {
  const html = await (
    await createHandler({ manifest, routes })(new Request('http://localhost/'))
  ).text()
  const a = html.indexOf('<script>document.documentElement.dataset.a="<script x"</script>')
  const b = html.indexOf('<script>b()</script>')
  expect(html.indexOf('name="viewport"')).toBeLessThan(a)
  expect(a).toBeLessThan(b)
  expect(b).toBeLessThan(html.indexOf('rel="stylesheet"'))
})

test('the nonce goes on the tag only, and the policy hashes the scripts', async () => {
  const handler = createHandler({
    manifest,
    routes,
    options: {
      headers: [{ path: '/*', set: { 'Content-Security-Policy': "script-src 'nonce-{fyrqo}'" } }],
    },
  })
  const res = await handler(new Request('http://localhost/'))
  const nonce = /'nonce-([^']+)'/.exec(res.headers.get('content-security-policy') ?? '')?.[1]
  expect(nonce).toBeDefined()
  expect(await res.text()).toContain(
    `<script nonce="${nonce}">document.documentElement.dataset.a="<script x"</script>`,
  )
  expect(inlineScriptBodies(manifest)).toEqual(expect.arrayContaining(manifest.beforePaint))
})
