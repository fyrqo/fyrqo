import { afterAll, describe, expect, test } from 'bun:test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { staticAdapter } from '#adapters/static'
import { builtEndpoints } from '#adapters/utils/endpoints'
import { createClient } from '#openapi/client'
import { createServer } from '#serve'
import type { Handler } from '#server'
import { leaveOut, prerenderPages } from '../../src/cli/prerender.ts'

const root = mkdtempSync(join(tmpdir(), 'fyrqo-prerender-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

/** A server entry: the routes as `fyrqo build` bundles them, and a handler echoing the URL. */
function entry(dir: string, routes: string, options = '{}'): string {
  const file = join(dir, 'entry.ts')
  writeFileSync(
    file,
    `export const routes = ${routes}
export const options = ${options}
export async function handler(req) {
  const url = new URL(req.url)
  return new Response('ts:' + url.host + url.pathname + url.search, { headers: { 'content-type': 'text/html' } })
}
`,
  )
  return file
}

/** A stand-in for the Rust binary's `app render <dir>`: writes each job's URL to its file. */
function fakeBinary(dir: string): string {
  const file = join(dir, 'app')
  writeFileSync(
    file,
    `#!/usr/bin/env bun
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
const [cmd, out, answers] = process.argv.slice(2)
if (cmd !== 'render') process.exit(2)
const said = {}
for (const job of JSON.parse(await Bun.stdin.text())) {
  mkdirSync(dirname(join(out, job.file)), { recursive: true })
  writeFileSync(join(out, job.file), 'rust:' + job.path)
  if (!job.page) said[job.file] = [['content-type', 'text/rust'], ['link', '</a>'], ['link', '</b>']]
}
if (answers) writeFileSync(answers, JSON.stringify(said))
`,
  )
  chmodSync(file, 0o755)
  return file
}

const routes = `[
  { id: '/', pattern: '/', layouts: [], page: { prerender: true } },
  { id: '/titles/[slug]', pattern: '/titles/[slug]', layouts: [], page: { prerender: { entries: () => [{ slug: 'a' }, { slug: 'b' }] } } },
  { id: '/live', pattern: '/live', layouts: [], page: {} },
  { id: '/news', pattern: '/news', layouts: [], page: { prerender: true, revalidate: 60 } },
  { id: '/feed.json', pattern: '/feed.json', layouts: [], endpoint: { GET: () => {}, prerender: true } },
  { id: '/plans', pattern: '/plans', layouts: [], endpoint: { GET: () => {}, prerender: true, revalidate: 60 } },
]`

test('an answer that is no text is no copy to start with', async () => {
  const dir = mkdtempSync(join(root, 'bytes-'))
  mkdirSync(join(dir, 'client'))
  writeFileSync(join(dir, 'serve.json'), '{}')
  const file = entry(dir, '[]')
  const answers = `{ '/logo': new Uint8Array([0, 200, 255]), '/note': 'plain' }`
  const endpoint = (id: string): string =>
    `{ id: '${id}', pattern: '${id}', layouts: [], endpoint: { GET: () => {}, prerender: true, revalidate: 60 } }`
  writeFileSync(
    file,
    `export const routes = [${endpoint('/logo')}, ${endpoint('/note')}]
export const options = {}
export const handler = (request) => new Response((${answers})[new URL(request.url).pathname])
`,
  )
  await prerenderPages(file, join(dir, 'client'), () => {})
  const seed = JSON.parse(readFileSync(join(dir, 'seed.json'), 'utf8'))
  expect(Object.keys(seed)).toEqual(['GET /note'])
  expect(seed['GET /note'].headers).toEqual([['content-type', 'text/plain;charset=utf-8']])
})

test('the Rust build prerenders the same pages, dynamic entries included', async () => {
  for (const runtime of ['ts', 'rust'] as const) {
    const dir = mkdtempSync(join(root, `${runtime}-`))
    const client = join(dir, 'client')
    mkdirSync(client)
    writeFileSync(join(dir, 'serve.json'), '{}')
    const native = runtime === 'rust' ? { binary: fakeBinary(dir), outDir: dir } : undefined
    const seen: string[] = []
    const written = await prerenderPages(entry(dir, routes), client, () => {}, native, {
      detail: true,
      rendered(path, page, body, seed) {
        const size =
          typeof body === 'number'
            ? body
            : typeof body === 'string'
              ? Buffer.byteLength(body)
              : body.byteLength
        expect(size).toBeGreaterThan(0)
        seen.push(`${seed ? 'cache' : page ? 'html' : 'api'} ${path}`)
      },
    })
    expect(seen.sort()).toEqual([
      'api /feed.json',
      'cache /news',
      'cache /plans',
      'html /',
      'html /titles/a',
      'html /titles/b',
    ])
    expect(written).toEqual(['/', '/titles/a', '/titles/b'])
    // A GET endpoint is written as it is; a page with `revalidate` is not a file: its copy starts the cache.
    expect(existsSync(join(client, 'feed.json'))).toBe(true)
    expect(existsSync(join(client, 'news.html'))).toBe(false)
    const seed = JSON.parse(readFileSync(join(dir, 'seed.json'), 'utf8'))
    expect(Object.keys(seed)).toEqual(['/news', 'GET /plans'])
    const from = runtime === 'rust' ? 'rust:' : 'ts:localhost'
    expect([seed['/news'].body, seed['GET /plans'].body]).toEqual([`${from}/news`, `${from}/plans`])
    expect(seed['GET /plans'].headers).toContainEqual([
      'content-type',
      runtime === 'rust' ? 'text/rust' : 'text/html',
    ])
    // What an endpoint said comes from the renderer too, a header it repeated in one line.
    expect(builtEndpoints(dir)).toEqual({
      '/feed.json':
        runtime === 'rust'
          ? { 'content-type': 'text/rust', link: '</a>, </b>' }
          : { 'content-type': 'text/html' },
    })
    for (const [path, file] of [
      ['/', 'index.html'],
      ['/titles/a', 'titles/a.html'],
      ['/titles/b', 'titles/b.html'],
    ] as const)
      expect(readFileSync(join(client, file), 'utf8')).toBe(
        runtime === 'rust' ? `rust:${path}` : `ts:localhost${path}`,
      )
  }
})

describe('what a prerendered endpoint answers besides its body', () => {
  /** A build with the real handler, and its server over the files. */
  async function built(env: Record<string, string> = {}) {
    const dir = mkdtempSync(join(root, 'endpoints-'))
    const client = join(dir, 'client')
    mkdirSync(client)
    const headers = [{ path: '/', set: { 'x-rule': '1', 'cache-control': 'no-cache' } }]
    writeFileSync(join(dir, 'serve.json'), JSON.stringify({ static: { headers } }))
    const file = join(dir, 'entry.ts')
    writeFileSync(
      file,
      `import { createHandler } from '${join(import.meta.dir, '../../src/server/index.ts')}'
const at = (pattern, GET, more) => ({ id: pattern, pattern, layouts: [], endpoint: { prerender: true, GET, ...more } })
export const routes = [
  at('/api/plans', () => Response.json([{ id: 'pro', price: 10 }])),
  at('/feed', () => new Response('<rss/>', { headers: {
    'content-type': 'application/rss+xml', 'cache-control': 'public, max-age=600', 'x-own': '1', 'set-cookie': 'a=1',
  } })),
  at('/hello', () => new Response('hello')),
  at('/internal/data.json', () => Response.json({ customers: 3 })),
  at('/news.html', () => new Response('news', { headers: { 'content-type': 'text/plain', 'x-own': '1' } })),
  at('/seeded', () => Response.json(['a'], { headers: { 'x-own': '1' } }), { revalidate: 60 }),
  at('/chart', () => new Response(new Uint8Array([137, 80, 255]), { headers: { 'content-type': 'image/png' } }), { revalidate: 60 }),
]
export const options = ${JSON.stringify({ headers })}
export const handler = createHandler({ routes, manifest: { islands: {}, loader: '' }, options })
`,
    )
    await prerenderPages(file, client, () => {})
    const { handler }: { handler: Handler } = await import(file)
    const written = JSON.parse(readFileSync(join(dir, 'serve.json'), 'utf8'))
    const server = createServer(handler, { env, static: { ...written.static, dir: client } })
    return {
      dir,
      client,
      ask: (path: string) => server.fetch(new Request(`http://acme.test${path}`)),
    }
  }

  test('is noted by the build, but not what a rule or the server says', async () => {
    const { dir } = await built()
    const json = { 'content-type': 'application/json;charset=utf-8' }
    const noted = {
      '/api/plans': json,
      '/feed': {
        'cache-control': 'public, max-age=600',
        'content-type': 'application/rss+xml',
        'x-own': '1',
      },
      '/hello': { 'content-type': 'text/plain;charset=utf-8' },
      '/internal/data.json': json,
      '/news.html': { 'content-type': 'text/plain', 'x-own': '1' },
    }
    expect(builtEndpoints(dir)).toEqual(noted)
    // The copy that a cache starts with has them too.
    const { seed } = await import(join(dir, 'seed.js'))
    expect(seed['GET /seeded'].headers.sort()).toEqual([...Object.entries(json), ['x-own', '1']])
    // It keeps text: of a picture only its first visitor's render is right.
    expect(Object.keys(seed)).toEqual(['GET /seeded'])
  })

  test('comes with the file: the typed client gets the data, a feed its type', async () => {
    const { client, ask } = await built()
    expect(readFileSync(join(client, 'api', 'plans'), 'utf8')).toBe('[{"id":"pro","price":10}]')
    const send = (input: RequestInfo | URL) => ask(new URL(new Request(input).url).pathname)
    const api = createClient<Record<string, never>>({
      baseUrl: 'http://acme.test',
      fetch: Object.assign(send, { preconnect: fetch.preconnect }),
    })
    const get: (path: string) => Promise<unknown> = Reflect.get(api, 'get')
    expect(await get('/api/plans')).toEqual([{ id: 'pro', price: 10 }])
    const named = ['content-type', 'cache-control', 'x-own', 'x-rule', 'set-cookie'] as const
    const said = async (path: string) => {
      const { headers } = await ask(path)
      return named.map((name) => headers.get(name))
    }
    expect(await said('/feed')).toEqual([
      'application/rss+xml',
      'public, max-age=600',
      '1',
      '1',
      null,
    ])
    // The rule counts where the endpoint says nothing itself.
    expect(await said('/hello')).toEqual(['text/plain;charset=utf-8', 'no-cache', null, '1', null])
    expect(await said('/news.html')).toEqual(['text/plain', 'no-cache', '1', '1', null])
  })

  test('is no file of the app’s own: a deployment that leaves the route out does not send it', async () => {
    const { ask } = await built({ FYRQO_ROUTES_EXCLUDE: '/internal/**,/news.html' })
    for (const [path, status] of [
      ['/api/plans', 200],
      ['/internal/data.json', 404],
      ['/internal/%64ata.json', 404],
      ['/news.html', 404],
    ] as const)
      expect([path, (await ask(path)).status]).toEqual([path, status])
  })
})

describe('the sitemap of a site in one language (RFC 0054)', () => {
  /** Builds with either way to write pages. `more`: routes beside two pages, one of them with `noindex`. */
  async function built(
    statically: boolean,
    slashes: 'never' | 'always',
    { more = '', own = false, i18n = '' } = {},
  ) {
    const dir = mkdtempSync(join(root, 'sitemap-'))
    const client = join(dir, 'client')
    mkdirSync(client)
    if (own) writeFileSync(join(client, 'sitemap.xml'), 'mine')
    const file = join(dir, 'entry.ts')
    writeFileSync(
      file,
      `import { createHandler } from '${join(import.meta.dir, '../../src/server/index.ts')}'
const page = (pattern, head, entries) => ({ id: pattern, pattern, layouts: [], page: { prerender: entries ? { entries } : true, head, default: () => 'page' } })
const none = { meta: [{ name: 'robots', content: 'noindex, follow' }] }
export const routes = [page('/'), page('/about'), page('/secret', none), page('/tags/[tag]', undefined, () => [{ tag: 'a&b' }, { tag: 'ü' }]),
  { id: '/feed.json', pattern: '/feed.json', layouts: [], endpoint: { prerender: true, GET: () => Response.json([]) } }, ${more}]
export const options = { site: 'https://acme.dev', trailingSlash: '${slashes}'${i18n} }
export const handler = createHandler({ routes, manifest: { islands: {}, loader: '' }, options })
`,
    )
    if (statically) {
      const ctx = { outDir: dir, clientDir: client, serverEntry: file, trailingSlash: slashes }
      await staticAdapter().build({ ...ctx, log: () => {} })
    } else await prerenderPages(file, client, () => {})
    const written = join(statically ? join(dir, 'static') : client, 'sitemap.xml')
    return existsSync(written) ? readFileSync(written, 'utf8') : undefined
  }

  for (const statically of [false, true])
    describe(statically ? 'a static site' : 'a server', () => {
      test('has the pages at their addresses, without those with `noindex`', async () => {
        for (const [slashes, end] of [
          ['never', ''],
          ['always', '/'],
        ] as const) {
          const text = (await built(statically, slashes)) ?? ''
          const of = [...text.matchAll(/<loc>([^<]*)<\/loc>/g)].map(([, address]) => address)
          expect(of).toEqual([
            'https://acme.dev/',
            `https://acme.dev/about${end}`,
            `https://acme.dev/tags/%C3%BC${end}`,
            `https://acme.dev/tags/a%26b${end}`,
          ])
          expect(text).toStartWith('<?xml version="1.0" encoding="UTF-8"?>\n<urlset ')
        }
      })

      test('has each page once where all languages have the same addresses', async () => {
        const i18n = `, i18n: { source: 'en', locales: [{ code: 'en', name: 'English', dir: 'ltr' }, { code: 'de', name: 'Deutsch', dir: 'ltr' }],
          routing: 'none', queryParam: 'lang', detect: ['cookie'], cookie: { name: 'lang', maxAge: 60 }, catalogs: {}, site: 'https://acme.dev' }`
        expect(await built(statically, 'never', { i18n })).toBe(await built(statically, 'never'))
      })

      test('is the app’s own where it has one', async () => {
        expect(await built(statically, 'never', { own: true })).toBe('mine')
        const route = (prerender: boolean) =>
          `{ id: '/sitemap.xml', pattern: '/sitemap.xml', layouts: [], endpoint: { ${prerender ? 'prerender: true, ' : ''}GET: () => new Response('routed') } }`
        expect(await built(statically, 'never', { more: route(true) })).toBe('routed')
        // A server answers for it: no file may stand in its way.
        if (!statically)
          expect(await built(statically, 'never', { more: route(false) })).toBeUndefined()
      })
    })
})

describe('the address a prerendered page reads as its `url`', () => {
  const at = (path: string) =>
    `{ id: '${path}', pattern: '${path}', layouts: [], page: { prerender: true } }`
  /** Builds two pages: one makes links of its address, the other has it in an island's props and names a port. */
  async function built(options: string, ogSite?: string) {
    const dir = mkdtempSync(join(root, 'address-'))
    const client = join(dir, 'client')
    mkdirSync(client)
    const file = join(dir, 'entry.ts')
    writeFileSync(
      file,
      `export const routes = [${at('/share')}, ${at('/port')}]
export const options = ${options}
export async function handler(req) {
  const { href, pathname } = new URL(req.url)
  const share = '<a href="https://social.example/?u=' + encodeURIComponent(href) + '">Share</a>'
  const other = '<b data-p="{&quot;url&quot;:&quot;' + href + '&quot;}" title="http://localhost:3977/">' + href + '</b>'
  return new Response(pathname === '/port' ? other : share)
}
`,
    )
    const log: string[] = []
    await prerenderPages(file, client, (line) => log.push(line), undefined, undefined, ogSite)
    const page = readFileSync(join(client, 'share.html'), 'utf8')
    return {
      href: decodeURIComponent(/u=([^"]*)/.exec(page)?.[1] ?? ''),
      warned: log.filter((line) => line.startsWith('warning')),
    }
  }

  test('is where the site runs, if the config says so', async () => {
    const i18n = `{ i18n: { source: 'en', locales: [{ code: 'en', name: 'English', dir: 'ltr' }],
      routing: 'prefix-except-source', queryParam: 'lang', detect: ['url'], cookie: false, catalogs: {},
      site: 'https://acme.example' } }`
    for (const [options, og, href] of [
      ['{}', 'https://acme.dev/', 'https://acme.dev/share'],
      ["{ site: 'https://acme.dev' }", undefined, 'https://acme.dev/share'],
      ["{ site: 'https://acme.dev' }", 'https://img.example', 'https://acme.dev/share'],
      [i18n, undefined, 'https://acme.example/share'],
      [i18n, 'https://acme.dev', 'https://acme.example/share'],
    ] as const)
      expect(await built(options, og)).toEqual({ href, warned: [] })
  })

  test('needs a protocol, and the build says so', async () => {
    for (const site of ['acme.dev', 'acme.dev:443', '//acme.dev'])
      await expect(built('{}', site)).rejects.toThrow(
        `needs its protocol: "https://…", not "${site}"`,
      )
  })

  test('is the build’s own without that, and the build names the pages that hold it', async () => {
    const { href, warned } = await built('{}')
    expect(href).toBe('http://localhost/share')
    expect(warned).toHaveLength(1)
    expect(warned[0]).toContain('Set `app.site`')
    expect(warned[0]).toEndWith(': /share')
  })

  test('reaches the Rust renderer, also for the copies a cache starts with', async () => {
    const dir = mkdtempSync(join(root, 'address-rust-'))
    const client = join(dir, 'client')
    mkdirSync(client)
    const native = { binary: fakeBinary(dir), outDir: dir }
    const file = entry(dir, routes)
    await prerenderPages(file, client, () => {}, native, undefined, 'https://acme.dev')
    expect(readFileSync(join(client, 'titles/a.html'), 'utf8')).toBe(
      'rust:https://acme.dev/titles/a',
    )
    const seed = JSON.parse(readFileSync(join(dir, 'seed.json'), 'utf8'))
    expect(seed['/news'].body).toBe('rust:https://acme.dev/news')
  })
})

test('two prerendered routes that write the same file fail the build, naming both', async () => {
  const dir = mkdtempSync(join(root, 'clash-'))
  const client = join(dir, 'client')
  mkdirSync(client)
  writeFileSync(join(client, 'about.html'), 'from public/')
  const clash = `[
    { id: '/', pattern: '/', layouts: [], page: { prerender: true } },
    { id: '/index', pattern: '/index', layouts: [], page: { prerender: true } },
    { id: '/about', pattern: '/about', layouts: [], page: { prerender: true } },
    { id: '/fine', pattern: '/fine', layouts: [], page: { prerender: true } },
  ]`
  const run = prerenderPages(entry(dir, clash), client, () => {})
  await expect(run).rejects.toThrow('index.html: /, /index')
  await expect(prerenderPages(entry(dir, clash), client, () => {})).rejects.toThrow(
    'about.html: public/about.html, /about',
  )
  // Nothing was written: the check runs before the first page.
  expect(readFileSync(join(client, 'about.html'), 'utf8')).toBe('from public/')
})

test('domain-based locales: the sitemap lists every host’s pages', async () => {
  const dir = mkdtempSync(join(root, 'domains-'))
  const client = join(dir, 'client')
  mkdirSync(client)
  const i18n = JSON.stringify({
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
  })
  const pages = `[{ id: '/pricing', pattern: '/pricing', layouts: [], page: { prerender: true } }]`
  // Domain pages live under each host's folder: none is a root-relative file.
  expect(await prerenderPages(entry(dir, pages, `{ i18n: ${i18n} }`), client, () => {})).toEqual([])
  expect(readFileSync(join(client, 'acme.es', 'pricing.html'), 'utf8')).toBe('ts:acme.es/pricing')
  const map = readFileSync(join(client, 'sitemap.xml'), 'utf8')
  expect(map).toContain('<loc>https://acme.dev/pricing</loc>')
  expect(map).toContain('<loc>https://acme.es/pricing</loc>')
})

describe('prefix locales: the page at / that opens the source locale', () => {
  const i18n = JSON.stringify({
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
  })
  const home = `[{ id: '/', pattern: '/', layouts: [], page: { prerender: true } }]`
  const chooser = '<!doctype html><title>Choose a language</title>'

  test('is written next to the prerendered pages', async () => {
    const dir = mkdtempSync(join(root, 'prefix-'))
    const client = join(dir, 'client')
    mkdirSync(client)
    const written = await prerenderPages(entry(dir, home, `{ i18n: ${i18n} }`), client, () => {})
    expect(written).toEqual(['/en', '/es'])
    expect(readFileSync(join(client, 'index.html'), 'utf8')).toContain('content="0;url=/en"')
  })

  for (const runtime of ['ts', 'rust'] as const)
    test(`never replaces an authored public/index.html (${runtime}): the build stops and names both`, async () => {
      const dir = mkdtempSync(join(root, `prefix-${runtime}-`))
      const client = join(dir, 'client')
      mkdirSync(client)
      writeFileSync(join(client, 'index.html'), chooser)
      const native = runtime === 'rust' ? { binary: fakeBinary(dir), outDir: dir } : undefined
      const run = prerenderPages(entry(dir, home, `{ i18n: ${i18n} }`), client, () => {}, native)
      await expect(run).rejects.toThrow(
        "index.html: public/index.html, the page that opens /en from / (i18n routing 'prefix')",
      )
      // Before a page is rendered, and the authored file is as it was.
      expect(existsSync(join(client, 'en.html'))).toBe(false)
      expect(readFileSync(join(client, 'index.html'), 'utf8')).toBe(chooser)
    })

  test('reserves nothing when the source locale has no prerendered home page', async () => {
    const dir = mkdtempSync(join(root, 'prefix-free-'))
    const client = join(dir, 'client')
    mkdirSync(client)
    writeFileSync(join(client, 'index.html'), chooser)
    const about = `[{ id: '/about', pattern: '/about', layouts: [], page: { prerender: true } }]`
    await prerenderPages(entry(dir, about, `{ i18n: ${i18n} }`), client, () => {})
    expect(readFileSync(join(client, 'index.html'), 'utf8')).toBe(chooser)
    expect(existsSync(join(client, 'en', 'about.html'))).toBe(true)
  })
})

test('TS and native renderers request trailing slashes without changing output file names', async () => {
  for (const runtime of ['ts', 'rust']) {
    const dir = mkdtempSync(join(root, 'slash-'))
    const client = join(dir, 'client')
    mkdirSync(client)
    const native = runtime === 'rust' ? { binary: fakeBinary(dir), outDir: dir } : undefined
    const file = entry(dir, routes, "{trailingSlash:'always'}")
    await prerenderPages(file, client, () => {}, native)
    expect(readFileSync(join(client, 'titles/a.html'), 'utf8')).toEndWith('/titles/a/')
    expect(readFileSync(join(client, 'feed.json'), 'utf8')).toEndWith('/feed.json')
  }
})

describe('for a server that can not be started here', () => {
  const ROUTES = `[
    { id: '/', pattern: '/', layouts: [], page: {} },
    { id: '/about', pattern: '/about', layouts: [], page: { prerender: true } },
    { id: '/form', pattern: '/form', layouts: [], page: { prerender: true, action: () => {} } },
    { id: '/blog/[slug]', pattern: '/blog/[slug]', layouts: [], page: { prerender: { entries: () => { throw new Error('asked') } } } },
    { id: '/plans', pattern: '/plans', layouts: [], page: { prerender: true, revalidate: 60 }, endpoint: { GET: () => {}, prerender: true } },
  ]`
  const ask = (routes: string, options: string, og = false) => {
    const dir = mkdtempSync(join(root, 'foreign-'))
    return leaveOut(entry(dir, routes, options), dir, { system: 'linux-arm64', og })
  }

  test('the routes that it renders at each request are named, and nothing of them runs', async () => {
    expect(await ask(ROUTES, '{}')).toEqual(['/about', '/blog/[slug]', '/plans'])
    expect(await ask("[{ id: '/', pattern: '/', layouts: [], page: {} }]", '{}', true)).toEqual([])
  })

  test('what no server makes of the pages stops the build', async () => {
    const site = "{ i18n: { locales: ['en'], routing: 'prefix', site: 'https://x.dev' } }"
    await expect(ask(ROUTES, site, true)).rejects.toThrow(
      "The server is for linux-arm64 and can't be started here, so its pages with `prerender` can't be made now, and the preview images of `og` and the sitemap would be missing. Build on linux-arm64",
    )
    // The app has its own.
    const dir = mkdtempSync(join(root, 'foreign-'))
    writeFileSync(join(dir, 'sitemap.xml'), '')
    expect(
      await leaveOut(entry(dir, ROUTES, site), dir, { system: 'linux-arm64', og: false }),
    ).toHaveLength(3)
  })
})
