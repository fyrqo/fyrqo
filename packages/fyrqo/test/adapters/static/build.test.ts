import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
  const log: string[] = []
  mkdirSync(join(ctx.clientDir, '.well-known'))
  writeFileSync(join(ctx.clientDir, '.well-known', 'info.txt'), 'public')
  await staticAdapter().build({ ...ctx, log: (line) => log.push(line) })
  expect(log.join('\n')).toContain('5 deployable files')
  for (const f of ['index.html', 'about.html', '404.html', '_headers', '.well-known/info.txt'])
    expect(existsSync(join(ctx.outDir, 'static', f))).toBe(true)
})

test('the static report counts the written body once per file, including the fallback and GET endpoints', async () => {
  const ctx = app(`[
    {id:'/', pattern:'/', layouts:[],page:{}},
    {id:'/feed.json', pattern:'/feed.json', layouts:[],endpoint:{GET(){}}}
  ]`)
  const lines: string[] = []
  await staticAdapter().build({
    ...ctx,
    log: () => {},
    report: {
      detail: true,
      rendered(path, page, body) {
        if (typeof body === 'number' || typeof body === 'string')
          throw new Error('expected written bytes')
        lines.push(`${page ? 'html' : 'api'} ${path} ${body.byteLength}`)
      },
    },
  })
  expect(lines).toEqual(['html / 1', 'api /feed.json 10', 'html 404.html 14'])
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

describe('prefix locales: the page at / that opens the source locale', () => {
  const i18n = {
    source: 'en',
    locales: [
      { code: 'en', name: 'English', dir: 'ltr' },
      { code: 'es', name: 'Español', dir: 'ltr' },
    ],
    routing: 'prefix',
    queryParam: 'lang',
    detect: ['url'],
    cookie: false,
    catalogs: {},
  }
  /** A built app with prefix locales and these routes. */
  const localized = (routes: string): ReturnType<typeof app> => {
    const ctx = app(routes)
    writeFileSync(
      ctx.serverEntry,
      `${readFileSync(ctx.serverEntry, 'utf8')}\nexport const options = { i18n: ${JSON.stringify(i18n)} }\n`,
    )
    return ctx
  }
  const home = `{ id: '/', pattern: '/', layouts: [], page: {} }`
  const chooser = '<!doctype html><title>Choose a language</title>'

  test('is written when nothing else is at index.html', async () => {
    const ctx = localized(`[${home}]`)
    await staticAdapter().build({ ...ctx, log: () => {} })
    const out = join(ctx.outDir, 'static')
    expect(readFileSync(join(out, 'index.html'), 'utf8')).toContain('content="0;url=/en"')
    expect(readFileSync(join(out, 'en.html'), 'utf8')).toBe('/en')
  })

  test('never replaces an authored public/index.html: the build stops and names both', async () => {
    const ctx = localized(`[${home}]`)
    writeFileSync(join(ctx.clientDir, 'index.html'), chooser)
    const build = staticAdapter().build({ ...ctx, log: () => {} })
    await expect(build).rejects.toThrow(
      "index.html: public/index.html, the page that opens /en from / (i18n routing 'prefix')",
    )
    // Before a page is rendered, and the authored file is still what the output holds.
    const out = join(ctx.outDir, 'static')
    expect(existsSync(join(out, 'en.html'))).toBe(false)
    expect(readFileSync(join(out, 'index.html'), 'utf8')).toBe(chooser)
  })

  test('nor a route that writes index.html', async () => {
    const ctx = localized(
      `[${home}, { id: '/index.html', pattern: '/index.html', layouts: [], endpoint: { GET: () => new Response('') } }]`,
    )
    const build = staticAdapter().build({ ...ctx, log: () => {} })
    await expect(build).rejects.toThrow(
      "index.html: /index.html, the page that opens /en from / (i18n routing 'prefix')",
    )
  })

  test('is not written, and reserves nothing, without a home page in the source locale', async () => {
    const ctx = localized(`[{ id: '/about', pattern: '/about', layouts: [], page: {} }]`)
    writeFileSync(join(ctx.clientDir, 'index.html'), chooser)
    await staticAdapter().build({ ...ctx, log: () => {} })
    const out = join(ctx.outDir, 'static')
    expect(readFileSync(join(out, 'index.html'), 'utf8')).toBe(chooser)
    expect(existsSync(join(out, 'en', 'about.html'))).toBe(true)
  })
})

test('the build says which routes a static host leaves out, and why', async () => {
  const { notWritten } = await import('../../../src/adapters/static/index.ts')
  const handler = () => new Response('')
  const view = () => ''
  const left = notWritten([
    { id: '/', pattern: '/', layouts: [], page: { default: view } },
    { id: '/blog/[slug]', pattern: '/blog/[slug]', layouts: [], page: { default: view } },
    {
      id: '/docs/[slug]',
      pattern: '/docs/[slug]',
      layouts: [],
      page: { default: view, prerender: { entries: () => [] } },
    },
    {
      id: '/contact',
      pattern: '/contact',
      layouts: [],
      page: { default: view, action: () => ({}) },
    },
    { id: '/api/login', pattern: '/api/login', layouts: [], endpoint: { POST: handler } },
    {
      id: '/api/items',
      pattern: '/api/items',
      layouts: [],
      endpoint: { GET: handler, DELETE: handler },
    },
    { id: '/api/users/[id]', pattern: '/api/users/[id]', layouts: [], endpoint: { GET: handler } },
    { id: '/feed.xml', pattern: '/feed.xml', layouts: [], endpoint: { GET: handler } },
  ])
  expect(left).toEqual([
    { route: '/blog/[slug]', why: 'a dynamic page without `prerender = { entries }`' },
    { route: '/contact', why: "the page's `action` (form POST)" },
    { route: '/api/login', why: 'POST' },
    { route: '/api/items', why: 'DELETE' },
    {
      route: '/api/users/[id]',
      why: 'GET of a dynamic endpoint without `prerender = { entries }`',
    },
  ])
  // In the build's output, once, after what it wrote.
  const ctx = app(`[
    { id: '/', pattern: '/', layouts: [], page: {} },
    { id: '/api/login', pattern: '/api/login', layouts: [], endpoint: { POST: () => new Response('') } },
  ]`)
  const logs: string[] = []
  await staticAdapter().build({ ...ctx, log: (m) => logs.push(m) })
  expect(logs.at(-1)).toBe(
    'static: not served by a static host (a server adapter serves them):\n  /api/login  POST',
  )
})

describe('route rules on a static host', () => {
  test('a rate limit stops the build, named where it is set: the paths would be open', async () => {
    const ctx = app(`[
      { id: 'admin', pattern: '/admin', layouts: [{ rules: { rateLimit: { limit: 5, window: 60 } } }],
        layoutIds: ['admin/+layout'], page: {} },
    ]`)
    await expect(staticAdapter().build({ ...ctx, log: () => {} })).rejects.toThrow(
      "/admin: `rateLimit` (from admin/+layout): a static host can't limit requests",
    )
  })

  test('the other server-only rules are warnings naming the rule', async () => {
    const ctx = app(`[
      { id: 'about', pattern: '/about', layouts: [], page: { rules: { timeout: 1000, bodyLimit: 10 } } },
    ]`)
    const logged: string[] = []
    await staticAdapter().build({ ...ctx, log: (m) => logged.push(m) })
    expect(logged).toContain(
      'static: /about: `timeout` (from about) needs a server; a static host serves the files without it',
    )
    expect(logged).toContain(
      'static: /about: `bodyLimit` (from about) needs a server; a static host serves the files without it',
    )
  })
})

test('always requests canonical URLs for static pages, endpoints and the 404 page', async () => {
  const ctx = app(`[
    { id: '/about', pattern: '/about', layouts: [], page: {} },
    { id: '/feed.xml', pattern: '/feed.xml', layouts: [], endpoint: {GET(){}} },
  ]`)
  await staticAdapter().build({ ...ctx, trailingSlash: 'always', log: () => {} })
  const read = (file: string) => readFileSync(join(ctx.outDir, 'static', file), 'utf8')
  expect(read('about.html')).toBe('/about/')
  expect(read('feed.xml')).toBe('/feed.xml')
  expect(read('404.html')).toBe('/__fyrqo_404__/')
})

test('optional Pages locale Worker serves only eligible, published document paths', async () => {
  const ctx = app(
    `['/', '/about', '/help', '/legal'].map(pattern => ({id:pattern,pattern,page:{},layouts:[]}))`,
  )
  const out = join(ctx.outDir, 'static')
  const build = () => staticAdapter({ localeWorker: true }).build({ ...ctx, log: () => {} })
  const options = {
    source: 'en',
    locales: ['en', 'es'].map((code) => ({ code, dir: 'ltr' })),
    routing: 'prefix-except-source',
    queryParam: 'lang',
    domains: {},
    cookie: { name: 'lang', maxAge: 300 },
    detect: ['url', 'cookie', 'country'],
    countries: { ES: 'es', US: 'en' },
    persistCountry: true,
    neutralPaths: ['/', '/about', '/legal'],
    unlocalized: ['/legal'],
    catalogs: { en: ['private text'] },
    head: { secret: 1 },
    script: 'private()',
  }
  writeFileSync(ctx.serverEntry, 'export const options=' + JSON.stringify({ i18n: options }), {
    flag: 'a',
  })
  await build()
  expect(JSON.parse(readFileSync(join(out, '_routes.json'), 'utf8'))).toEqual({
    version: 1,
    include: ['/', '/about'],
    exclude: [],
  })
  const entry = join(out, '_worker.js')
  expect(readFileSync(entry, 'utf8')).not.toMatch(/private text|private\(\)|secret/)
  const worker = (await import(entry)).default
  const assets = {
    ASSETS: { fetch: () => new Response('page', { headers: { 'content-type': 'text/html' } }) },
  }
  const request = (country: string) =>
    Object.assign(new Request('https://site.test/about?ref=x'), { cf: { country } })
  const redirect = await worker.fetch(request('ES'), assets)
  expect(redirect.status).toBe(302)
  expect(redirect.headers.get('location')).toBe('/es/about?ref=x')
  expect(redirect.headers.getSetCookie()).toEqual([
    'lang=es; Path=/; Max-Age=300; SameSite=Lax; Secure',
  ])
  const response = await worker.fetch(request('US'), assets)
  expect(await response.text()).toBe('page')
  expect(response.headers.get('set-cookie')).toContain('lang=en;')
  const veto = await worker.fetch(request('US'), { ...assets, allowLocaleCookie: () => false })
  expect(veto.headers.has('set-cookie')).toBe(false)
  writeFileSync(join(ctx.clientDir, '_routes.json'), '{}')
  await expect(build()).rejects.toThrow('public/_routes.json')
})
