import { afterAll, describe, expect, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { staticAdapter } from '../../../src/adapters/static/index.ts'

const root = mkdtempSync(join(tmpdir(), 'fyrqo-static-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

/** A built app: a client dir and a server entry with these routes. Its handler answers `req` with `body`. */
function app(
  routes: string,
  body = 'new URL(req.url).pathname',
  headers: Record<string, string> = { 'content-type': 'text/html' },
): { outDir: string; clientDir: string; serverEntry: string } {
  const outDir = mkdtempSync(join(root, 'app-'))
  const clientDir = join(outDir, 'client')
  mkdirSync(clientDir)
  const serverEntry = join(outDir, 'entry.ts')
  writeFileSync(
    serverEntry,
    `export const routes = ${routes}
export async function handler(req) {
  return new Response(${body}, { headers: ${JSON.stringify(headers)} })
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
  expect(log.join('\n')).toContain('6 deployable files')
  for (const f of [
    'index.html',
    'about.html',
    '404.html',
    '_headers',
    '.nojekyll',
    '.well-known/info.txt',
  ])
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
  expect(lines).toEqual(['html / 1', 'api /feed.json 10', 'html 404.html 4'])
})

test('an endpoint keeps the headers of its answer: in _headers, and said where its name tells no type', async () => {
  const ctx = app(
    `[
    { id: '/api/plans', pattern: '/api/plans', layouts: [], endpoint: { GET() {} } },
    { id: '/feed.json', pattern: '/feed.json', layouts: [], endpoint: { GET() {} } },
  ]`,
    "'{}'",
    { 'content-type': 'application/json', 'x-own': '1' },
  )
  const log: string[] = []
  await staticAdapter().build({ ...ctx, log: (line) => log.push(line) })
  expect(readFileSync(join(ctx.outDir, 'static', '_headers'), 'utf8')).toEndWith(
    '/api/plans\n  content-type: application/json\n  x-own: 1\n/feed.json\n  x-own: 1\n',
  )
  const said = log.filter((line) => line.includes('/api/plans'))
  expect(said).toHaveLength(1)
  expect(said[0]).toContain('/api/plans (application/json)')
  expect(said[0]).not.toContain('/feed.json')
})

test('pages are rendered at the address of the site: `origin`, else what the config names', async () => {
  const page = `[{ id: '/share', pattern: '/share', layouts: [], page: {} }]`
  const body = `'<link rel="canonical" href="' + req.url + '">'`
  for (const [options, ogSite, href] of [
    [{ origin: 'https://acme.example' }, 'https://acme.dev', 'https://acme.example/share'],
    [{}, 'https://acme.dev', 'https://acme.dev/share'],
    [{}, undefined, 'http://localhost/share'],
  ] as const) {
    const ctx = app(page, body)
    const log: string[] = []
    const site = ogSite ? { ogSite } : {}
    await staticAdapter(options).build({ ...ctx, ...site, log: (line) => log.push(line) })
    const html = readFileSync(join(ctx.outDir, 'static', 'share.html'), 'utf8')
    expect(html).toBe(`<link rel="canonical" href="${href}">`)
    const warned = log.filter((line) => line.startsWith('warning'))
    expect(warned.map((line) => line.split(': ').at(-1))).toEqual(ogSite ? [] : ['/share'])
  }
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

describe('every address of a translated export, asked from a plain file server', () => {
  /** A file server as any host runs one: the address decoded, then `.html`, then the folder's index. */
  const ask = (dir: string, address: string): string | undefined => {
    const path = decodeURIComponent(new URL(address, 'http://localhost').pathname)
    const file = [path, `${path}.html`, join(path, 'index.html')]
      .map((name) => join(dir, name))
      .find((at) => statSync(at, { throwIfNoEntry: false })?.isFile())
    return file && readFileSync(file, 'utf8')
  }
  const i18n = {
    source: 'en',
    locales: [
      { code: 'en', name: 'English', dir: 'ltr' },
      { code: 'ar', name: 'العربية', dir: 'rtl' },
    ],
    queryParam: 'lang',
    detect: ['url'],
    cookie: false,
    catalogs: {},
    site: 'https://acme.dev',
    pathTranslations: {
      ar: {
        '/about': '/%D8%AD%D9%88%D9%84',
        '/items/[name]': '/%D8%B9%D9%86%D8%A7%D8%B5%D8%B1/[name]',
      },
    },
  }
  const routes = `[
    { id: '/', pattern: '/', layouts: [], page: {} },
    { id: '/about', pattern: '/about', layouts: [], page: {} },
    { id: '/über-uns', pattern: '/%C3%BCber-uns', layouts: [], page: {} },
    { id: '/items/[name]', pattern: '/items/[name]', layouts: [], page: {
      prerender: { entries: () => ['a b', 'café', 'c++ & 50%', '\u{1f600}'].map((name) => ({ name })) },
    } },
    { id: '/files/[name]', pattern: '/files/[name]', layouts: [], endpoint: {
      GET() {}, prerender: { entries: () => [{ name: 'résumé 1.txt' }] },
    } },
  ]`

  for (const routing of ['prefix-except-source', 'prefix', 'domain'])
    test(routing, async () => {
      const ctx = app(routes)
      const domains = { 'acme.dev': 'en', 'acme.example': 'ar' }
      writeFileSync(
        ctx.serverEntry,
        `${readFileSync(ctx.serverEntry, 'utf8')}
export const options = { i18n: ${JSON.stringify({ ...i18n, routing, ...(routing === 'domain' ? { domains } : {}) })} }
`,
      )
      await staticAdapter().build({ ...ctx, log: () => {} })
      const out = join(ctx.outDir, 'static')
      const map = readFileSync(join(out, 'sitemap.xml'), 'utf8')
      const urls = [...map.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => new URL(m[1] ?? ''))
      expect(urls).toHaveLength(14)
      expect(urls.some((url) => /%D8%B9.*caf%C3%A9$/.test(url.href))).toBe(true)
      for (const url of urls) {
        const host = routing === 'domain' ? join(out, url.host) : out
        expect([url.href, ask(host, url.href)]).toEqual([url.href, url.pathname])
      }
      expect(ask(out, '/files/r%C3%A9sum%C3%A9%201.txt')).toBe('/files/r%C3%A9sum%C3%A9%201.txt')
    })

  for (const routing of ['query', 'none'])
    test(`${routing}: a file per language beside the page's own`, async () => {
      // The page's address and the language it was asked in.
      const ctx = app(
        routes,
        `new URL(req.url).pathname + ' ' + (/ar$/.exec(req.url) ?? /ar$/.exec(req.headers.get('cookie')) ?? 'en')`,
      )
      const { pathTranslations: _, ...shared } = i18n
      const options = { ...shared, routing, detect: ['url', 'cookie'], cookie: { name: 'locale' } }
      writeFileSync(
        ctx.serverEntry,
        `${readFileSync(ctx.serverEntry, 'utf8')}
export const options = { i18n: ${JSON.stringify(options)} }
`,
      )
      await staticAdapter().build({ ...ctx, log: () => {} })
      const out = join(ctx.outDir, 'static')
      const pages = ['a%20b', 'caf%C3%A9', 'c%2B%2B%20%26%2050%25', '%F0%9F%98%80']
        .map((name) => `/items/${name}`)
        .concat('/', '/about', '/%C3%BCber-uns')
      for (const page of pages) {
        expect([page, ask(out, page)]).toEqual([page, `${page} en`])
        // The names the script in the head opens, with and without the ending.
        const beside = `${page === '/' ? '/index' : page}.ar`
        for (const address of [beside, `${beside}.html`])
          expect([address, ask(out, address)]).toEqual([address, `${page} ar`])
      }
      // With `none` no address says a language: the sitemap has each page once.
      const map = join(out, 'sitemap.xml')
      const urls = [...readFileSync(map, 'utf8').matchAll(/<loc>(.*?)<\/loc>/g)].map(
        (m) => new URL(m[1] ?? ''),
      )
      expect(urls).toHaveLength(pages.length * (routing === 'none' ? 1 : 2))
      for (const url of urls)
        expect([url.href, ask(out, url.href)]).toEqual([url.href, `${url.pathname} en`])
    })

  test('an address no file can be named after is said, and named the same everywhere', async () => {
    const ctx = app(`[{ id: '/items/[name]', pattern: '/items/[name]', layouts: [], page: {
      prerender: { entries: () => ['a:b', 'a/b', 'plain'].map((name) => ({ name })) },
    } }]`)
    const log: string[] = []
    await staticAdapter().build({ ...ctx, log: (line) => log.push(line) })
    const out = join(ctx.outDir, 'static')
    expect(existsSync(join(out, 'items/a%3Ab.html'))).toBe(true)
    expect(existsSync(join(out, 'items/a%2Fb.html'))).toBe(true)
    const said = log.filter((line) => line.includes('/items/'))
    expect(said).toHaveLength(1)
    expect(said[0]).toContain('/items/a%3Ab, /items/a%2Fb')
    expect(said[0]).not.toContain('plain')
  })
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
  expect(read('about/index.html')).toBe('/about/')
  expect(read('feed.xml')).toBe('/feed.xml')
  expect(read('404.html')).toBe('/404/')
})

describe('404.html is the page of an address without a route', () => {
  const server = JSON.stringify(join(import.meta.dir, '../../../src/server/index.ts'))
  for (const pattern of ['/about', '/[year]', '/[...rest]'])
    for (const trailingSlash of ['never', 'always'] as const)
      test(`in an app with ${pattern}, trailingSlash '${trailingSlash}'`, async () => {
        const ctx = app('[]')
        writeFileSync(
          ctx.serverEntry,
          `import { createHandler } from ${server}
const page = { default: ({ params }) => 'page ' + JSON.stringify(params), prerender: { entries: () => [{ year: '1999', rest: 'a' }] } }
const missing = { default: ({ url }) => 'nothing at ' + url.pathname }
export const routes = [{ id: '${pattern}', pattern: '${pattern}', layouts: [], page }]
export const options = { trailingSlash: '${trailingSlash}' }
export const handler = createHandler({ routes, manifest: { islands: {}, loader: '' }, options, notFound: missing })
`,
        )
        await staticAdapter().build({ ...ctx, trailingSlash, log: () => {} })
        const text = readFileSync(join(ctx.outDir, 'static', '404.html'), 'utf8')
        expect(text).toContain('nothing at /404')
        expect(text).not.toContain('page {')
      })
})

test('404.html is the page of the folder that holds every page', async () => {
  const server = JSON.stringify(join(import.meta.dir, '../../../src/server/index.ts'))
  const built = async (pages: string[], folders: string[]) => {
    const ctx = app('[]')
    writeFileSync(
      ctx.serverEntry,
      `import { createHandler } from ${server}
const missing = (where) => ({ default: ({ url }) => 'missing in ' + where + ' at ' + url.pathname })
export const routes = ${JSON.stringify(pages)}.map((pattern) => ({ id: pattern, pattern, layouts: [], page: { default: () => 'page' } }))
export const fallbacks = ${JSON.stringify(folders)}.map((id) => ({ id, pattern: id, layouts: [], notFound: { page: missing(id), layouts: [] } }))
export const handler = createHandler({ routes, fallbacks, manifest: { islands: {}, loader: '' }, options: {} })
`,
    )
    await staticAdapter().build({ ...ctx, log: () => {} })
    return readFileSync(join(ctx.outDir, 'static', '404.html'), 'utf8')
  }
  const inAdmin = ['/admin', '/admin/projects', '/admin/projects/one']
  expect(await built(inAdmin, ['/admin'])).toContain('missing in /admin at /admin/404')
  expect(await built(inAdmin, ['/admin', '/'])).toContain('missing in /admin at /admin/404')
  // A folder that holds some of the pages only is not that of every address.
  expect(await built(inAdmin, ['/admin/projects', '/'])).toContain('missing in / at /404')
  expect(await built(['/administrators', '/admin'], ['/admin', '/'])).toContain(
    'missing in / at /404',
  )
})

describe("trailingSlash 'always': every page from a host that looks for a folder's index alone", () => {
  /** S3's website hosting: the file with exactly this name, for a folder its index. */
  const ask = (dir: string, address: string): string | undefined => {
    const path = decodeURIComponent(new URL(address, 'http://localhost').pathname)
    const file = join(dir, path.endsWith('/') ? join(path, 'index.html') : path)
    return existsSync(file) ? readFileSync(file, 'utf8') : undefined
  }
  const routes = `[
    { id: '/', pattern: '/', layouts: [], page: {} },
    { id: '/about', pattern: '/about', layouts: [], page: {} },
    { id: '/docs', pattern: '/docs', layouts: [], page: {} },
    { id: '/docs/index', pattern: '/docs/index', layouts: [], page: {} },
    { id: '/docs/caf%C3%A9', pattern: '/docs/caf%C3%A9', layouts: [], page: {} },
  ]`
  const paths = ['/', '/about/', '/docs/', '/docs/index/', '/docs/caf%C3%A9/']
  const always = { trailingSlash: 'always' as const, log: () => {} }

  test('in one language', async () => {
    const ctx = app(routes)
    await staticAdapter().build({ ...ctx, ...always })
    const out = join(ctx.outDir, 'static')
    expect(paths.map((path) => ask(out, path))).toEqual(paths)
    expect(existsSync(join(out, 'about.html'))).toBe(false)
  })

  for (const routing of ['prefix-except-source', 'domain', 'none'])
    test(`in two languages, with ${routing} routing`, async () => {
      const ctx = app(routes)
      const i18n = {
        source: 'en',
        locales: ['en', 'es'].map((code) => ({ code, name: code, dir: 'ltr' })),
        routing,
        domains: { 'acme.dev': 'en', 'acme.es': 'es' },
        queryParam: 'lang',
        detect: ['url', 'header'],
        cookie: false,
        catalogs: {},
      }
      writeFileSync(
        ctx.serverEntry,
        `${readFileSync(ctx.serverEntry, 'utf8')}\nexport const options = { i18n: ${JSON.stringify(i18n)} }\n`,
      )
      await staticAdapter().build({ ...ctx, ...always })
      const out = join(ctx.outDir, 'static')
      const folder = { domain: 'acme.es', none: '' }[routing] ?? 'es'
      // Without an address of its own, a language has its files beside the page's: a script opens them by name.
      const own = routing === 'none' ? ['/about.es.html', '/index.es.html'] : paths
      expect(own.map((path) => ask(join(out, folder), path))).not.toContain(undefined)
      const source = routing === 'domain' ? join(out, 'acme.dev') : out
      expect(paths.map((path) => ask(source, path))).toEqual(paths)
    })

  test("a file of the app's own in that place stops the build", async () => {
    const ctx = app(routes)
    mkdirSync(join(ctx.clientDir, 'about'))
    writeFileSync(join(ctx.clientDir, 'about', 'index.html'), 'mine')
    await expect(staticAdapter().build({ ...ctx, ...always })).rejects.toThrow(
      'about/index.html: public/about/index.html, /about',
    )
  })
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
