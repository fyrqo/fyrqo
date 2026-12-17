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
import { prerenderPages } from '../../src/cli/prerender.ts'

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
const [cmd, out] = process.argv.slice(2)
if (cmd !== 'render') process.exit(2)
for (const job of JSON.parse(await Bun.stdin.text())) {
  mkdirSync(dirname(join(out, job.file)), { recursive: true })
  writeFileSync(join(out, job.file), 'rust:' + job.path)
}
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
]`

test('the Rust build prerenders the same pages, dynamic entries included', async () => {
  for (const runtime of ['ts', 'rust'] as const) {
    const dir = mkdtempSync(join(root, `${runtime}-`))
    const client = join(dir, 'client')
    mkdirSync(client)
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
      'html /',
      'html /titles/a',
      'html /titles/b',
    ])
    expect(written).toEqual(['/', '/titles/a', '/titles/b'])
    // A GET endpoint is written as it is; a page with `revalidate` is not a file: its copy starts the cache.
    expect(existsSync(join(client, 'feed.json'))).toBe(true)
    expect(existsSync(join(client, 'news.html'))).toBe(false)
    const seed = JSON.parse(readFileSync(join(dir, 'seed.json'), 'utf8'))
    expect(Object.keys(seed)).toEqual(['/news'])
    expect(seed['/news'].body).toBe(runtime === 'rust' ? 'rust:/news' : 'ts:localhost/news')
    expect(readFileSync(join(dir, 'seed.js'), 'utf8')).toStartWith('export const seed = {')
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
