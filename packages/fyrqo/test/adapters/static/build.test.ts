import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { staticAdapter } from '../../../src/adapters/static/index.ts'

const root = mkdtempSync(join(tmpdir(), 'fyrqo-static-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

/** A built app: a client dir and a server entry with these routes. */
function app(routes: string): { outDir: string; clientDir: string; serverEntry: string } {
  const outDir = mkdtempSync(join(root, 'app-'))
  const clientDir = join(outDir, 'client')
  mkdirSync(clientDir)
  const serverEntry = join(outDir, 'entry.ts')
  writeFileSync(
    serverEntry,
    `export const routes = ${routes}
export async function handler(req) {
  return new Response(new URL(req.url).pathname, { headers: { 'content-type': 'text/html' } })
}
`,
  )
  return { outDir, clientDir, serverEntry }
}

test('routes that map to the same file fail the static build, each clash named once', async () => {
  const ctx = app(`[
    { id: '/', pattern: '/', layouts: [], page: {} },
    { id: '/index', pattern: '/index', layouts: [], page: {} },
    { id: '/404', pattern: '/404', layouts: [], page: {} },
    { id: '/about', pattern: '/about', layouts: [], page: {} },
  ]`)
  const build = staticAdapter().build({ ...ctx, log: () => {} })
  await expect(build).rejects.toThrow('index.html: /, /index')
  await expect(staticAdapter().build({ ...ctx, log: () => {} })).rejects.toThrow(
    '404.html: /404, the 404 page',
  )
  expect(existsSync(join(ctx.outDir, 'static', 'about.html'))).toBe(false)
})

test('distinct routes build', async () => {
  const ctx = app(`[
    { id: '/', pattern: '/', layouts: [], page: {} },
    { id: '/about', pattern: '/about', layouts: [], page: {} },
  ]`)
  await staticAdapter().build({ ...ctx, log: () => {} })
  for (const f of ['index.html', 'about.html', '404.html'])
    expect(existsSync(join(ctx.outDir, 'static', f))).toBe(true)
})

test('domain-based locales: every host’s pages, and a sitemap of them', async () => {
  const ctx = app(`[{ id: '/pricing', pattern: '/pricing', layouts: [], page: {} }]`)
  const i18n = {
    source: 'en',
    locales: [
      { code: 'en', name: 'English', dir: 'ltr' },
      { code: 'es', name: 'Español', dir: 'ltr' },
    ],
    routing: 'domain',
    domains: { 'acme.dev': 'en', 'acme.es': 'es' },
    queryParam: 'lang',
    detect: ['url'],
    cookie: false,
    catalogs: {},
    site: 'https://acme.dev',
  }
  writeFileSync(
    ctx.serverEntry,
    `${await Bun.file(ctx.serverEntry).text()}\nexport const options = { i18n: ${JSON.stringify(i18n)} }\n`,
  )
  await staticAdapter().build({ ...ctx, log: () => {} })
  const out = join(ctx.outDir, 'static')
  for (const f of ['acme.dev/pricing.html', 'acme.es/pricing.html'])
    expect(existsSync(join(out, f))).toBe(true)
  const map = await Bun.file(join(out, 'sitemap.xml')).text()
  expect(map).toContain('<loc>https://acme.dev/pricing</loc>')
  expect(map).toContain('<loc>https://acme.es/pricing</loc>')
})
