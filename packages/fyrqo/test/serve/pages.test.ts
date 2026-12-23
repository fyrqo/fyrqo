import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as resolve from '#i18n/resolve'
import { staticPages } from '#i18n/static'
import type { PageModule, RouteDef } from '#router'
import type { I18nOptions, I18nRouting, RouteLists } from '#spec'
import { createServer, type StaticOptions } from '../../src/serve/index.ts'
import { createHandler } from '../../src/server/index.ts'

// Prerendered pages as the TS server sends them; crates/fyrqo-server/tests/pages.rs checks the Rust one.
const folders: string[] = []
afterAll(() => {
  for (const dir of folders) rmSync(dir, { recursive: true, force: true })
})

const SLUGS = {
  '/about': '/%C3%BCber',
  '/internal': '/intern',
  '/internal/[name]': '/intern/[name]',
}

const options = (routing: I18nRouting, extra: Partial<I18nOptions> = {}): I18nOptions => ({
  source: 'en',
  locales: ['en', 'de', 'es'].map((code) => ({
    code,
    name: code,
    dir: 'ltr',
    og: code,
    plural: { categories: ['one', 'other'], expr: 'n == 1 ? 0 : 1' },
  })),
  routing,
  domains: routing === 'domain' ? { 'acme.test': 'en', 'acme.de': 'de' } : {},
  queryParam: 'lang',
  detect: ['url', 'cookie', 'header'],
  cookie: { name: 'fyrqo-locale', maxAge: 60 },
  catalogs: { en: [], de: [], es: [] },
  ...(routing === 'query' || routing === 'none' ? {} : { pathTranslations: { de: SLUGS } }),
  ...extra,
})

const page: PageModule = { default: () => 'rendered on request' }
const PAGES = ['/', '/about', '/docs/intro', '/internal', '/internal/runbook']
const routes: RouteDef[] = ['/', '/about', '/docs/[slug]', '/internal', '/internal/[name]'].map(
  (pattern) => ({ id: pattern, pattern, page, layouts: [] }),
)

/** The app's server over a folder that holds each page as the build writes it, named by its file. */
function server(
  written: I18nOptions,
  more: { files?: StaticOptions; routes?: RouteLists; i18n?: I18nOptions; own?: string[] } = {},
) {
  const { i18n = written } = more
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-pages-'))
  folders.push(dir)
  const files = PAGES.flatMap((path) => staticPages(written, path)).map((made) => made.file)
  // `own`: what the app has in `public/`.
  for (const file of [...files, ...(more.own ?? []).map((path) => path.slice(1))]) {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), file)
    // As one build writes them: two languages can have the same size and date.
    utimesSync(join(dir, file), 1e9, 1e9)
  }
  const handler = createHandler({
    routes,
    manifest: { islands: {}, loader: '' },
    options: { i18n, ...(more.routes ? { routes: more.routes } : {}) },
    i18n: resolve,
  })
  const app = createServer(handler, { static: { ...more.files, dir } })
  return async (path: string, headers: Record<string, string> = {}) => {
    const url = path.startsWith('http') ? path : `http://acme.test${path}`
    const response = await app.fetch(
      new Request(url, { headers: { accept: 'text/html', ...headers } }),
    )
    const text = await response.text()
    return {
      status: response.status,
      headers: response.headers,
      file: text.endsWith('.html') ? text : null,
      text,
    }
  }
}

describe('what names a page counts for its address in every language', () => {
  const headers = [
    { path: '/', set: { 'x-all': '1' } },
    { path: '/about', set: { 'x-about': '1', 'cache-control': 'public, max-age=60' } },
    { path: '/docs', set: { 'x-docs': '1' } },
    { path: '/es/docs', set: { 'x-es': '1' } },
  ]
  const named = (h: Headers): string[] => [...h.keys()].filter((k) => /^x-(?!all)/.test(k)).sort()

  test('header and cache rules, with the locale in front and with translated paths', async () => {
    const ask = server(options('prefix-except-source'), { files: { headers } })
    for (const [path, file, names] of [
      ['/', 'index.html', []],
      ['/de', 'de.html', []],
      ['/about', 'about.html', ['x-about']],
      ['/es/about', 'es/about.html', ['x-about']],
      ['/de/%C3%BCber', 'de/über.html', ['x-about']],
      ['/docs/intro', 'docs/intro.html', ['x-docs']],
      ['/de/docs/intro', 'de/docs/intro.html', ['x-docs']],
      ['/es/docs/intro', 'es/docs/intro.html', ['x-docs', 'x-es']],
    ] as const) {
      const r = await ask(path)
      expect([path, r.file, r.headers.get('x-all')]).toEqual([path, file, '1'])
      expect([path, ...named(r.headers)]).toEqual([path, ...names])
      if (path !== '/' && file.includes('ber.html'))
        expect(r.headers.get('cache-control')).toBe('public, max-age=60')
    }
  })

  test('in the folder of a host, and in a file beside the source', async () => {
    const domain = server(options('domain'), { files: { headers } })
    expect(named((await domain('/acme.de/%C3%BCber')).headers)).toEqual(['x-about'])
    for (const routing of ['query', 'none'] as const) {
      const ask = server(options(routing), { files: { headers } })
      for (const path of ['/about', '/about.es.html', '/about.html'])
        expect([path, ...named((await ask(path)).headers)]).toEqual([path, 'x-about'])
    }
  })

  test('a page the deployment leaves out is not sent from its file in any language', async () => {
    process.env.FYRQO_ROUTES_EXCLUDE = '/internal'
    try {
      for (const [routing, paths] of [
        [
          'prefix-except-source',
          ['/internal', '/es/internal/runbook', '/de/intern', '/de/intern/runbook'],
        ],
        ['prefix', ['/en/internal', '/es/internal/runbook', '/de/intern/runbook']],
        [
          'domain',
          ['/internal/runbook', 'http://acme.de/intern/runbook', '/acme.de/intern/runbook'],
        ],
        ['query', ['/internal/runbook', '/internal/runbook?lang=es', '/internal/runbook.es.html']],
        ['none', ['/internal/runbook', '/internal/runbook.es', '/internal/runbook.es.html']],
      ] as const) {
        const ask = server(options(routing))
        for (const path of paths)
          expect([routing, path, (await ask(path)).status]).toEqual([routing, path, 404])
        expect((await ask(routing === 'prefix' ? '/en/about' : '/about')).status).toBe(200)
      }
    } finally {
      delete process.env.FYRQO_ROUTES_EXCLUDE
    }
  })

  test('a file of the app’s own is no route: the lists do not count for it, nor does the reader’s language', async () => {
    const own = ['/site-association', '/proof-1a2b.html', '/legal/terms.html']
    for (const routing of ['prefix-except-source', 'prefix', 'domain', 'query', 'none'] as const)
      for (const lists of [undefined, { include: [{ path: '/internal' }] }]) {
        const ask = server(options(routing), { own, ...(lists ? { routes: lists } : {}) })
        for (const path of own)
          for (const headers of [{}, { 'accept-language': 'es' }]) {
            const r = await ask(path, headers)
            expect([routing, path, r.status, r.text]).toEqual([routing, path, 200, path.slice(1)])
            expect(r.headers.get('vary')).toBeNull()
          }
      }
  })

  test('an include list names a page once for every language', async () => {
    const ask = server(options('prefix-except-source'), {
      routes: { include: [{ path: '/about' }] },
    })
    expect((await ask('/de/%C3%BCber')).file).toBe('de/über.html')
    expect((await ask('/es/about')).file).toBe('es/about.html')
    expect((await ask('/es/docs/intro')).status).toBe(404)
  })
})

describe('one address for every language', () => {
  const spanish = { 'accept-language': 'es-MX,en;q=0.5' }
  const saved = { 'accept-language': 'es', cookie: 'fyrqo-locale=de' }
  const varies = (h: Headers): string[] => (h.get('vary') ?? '').split(', ').filter(Boolean)

  test('a prerendered page is the file of the reader’s language', async () => {
    for (const routing of ['query', 'none'] as const) {
      const ask = server(options(routing))
      for (const [path, headers, file] of [
        ['/about', {}, 'about.html'],
        ['/about', spanish, 'about.es.html'],
        ['/about', saved, 'about.de.html'],
        ['/', saved, 'index.de.html'],
        ['/docs/intro?x=1', spanish, 'docs/intro.es.html'],
      ] as const) {
        const r = await ask(path, headers)
        expect([routing, path, r.file]).toEqual([routing, path, file])
        // What was asked: the cookie, and without one the browser's languages.
        expect(varies(r.headers)).toEqual(
          headers === saved ? ['Cookie'] : ['Cookie', 'Accept-Language'],
        )
      }
    }
  })

  test('an address that names a language is that one', async () => {
    const ask = server(options('query'))
    for (const [path, file] of [
      ['/about?lang=es', 'about.es.html'],
      ['/about?lang=en', 'about.html'],
      ['/about.es.html', 'about.es.html'],
      ['/about.es.html?lang=en', 'about.es.html'],
    ] as const) {
      const r = await ask(path, saved)
      expect([path, r.file, varies(r.headers)]).toEqual([path, file, []])
    }
    expect((await ask('/about?lang=xx', saved)).file).toBe('about.de.html')
  })

  test('a language the page is not published in is a 404, and its other ones are left', async () => {
    const pages = [{ path: '/about', locales: ['en', 'de'] }]
    for (const routing of ['query', 'none'] as const) {
      const ask = server(options(routing, { pages }))
      for (const [headers, file] of [
        [{ 'accept-language': 'es' }, 'about.html'],
        [{ 'accept-language': 'es,de;q=0.5' }, 'about.de.html'],
        [{ ...saved, cookie: 'fyrqo-locale=es' }, 'about.html'],
      ] as const)
        expect([routing, (await ask('/about', headers)).file]).toEqual([routing, file])
      if (routing === 'query') expect((await ask('/about?lang=es')).status).toBe(404)
    }
  })

  test('what the build did not write is rendered', async () => {
    const all = options('none')
    const ask = server({ ...all, detect: ['url'] }, { i18n: all })
    expect((await ask('/about')).file).toBe('about.html')
    const r = await ask('/about', spanish)
    expect([r.status, r.file]).toEqual([200, null])
    expect(varies(r.headers)).toEqual(['Cookie', 'Accept-Language'])
  })

  test('each language has a tag of its own', async () => {
    const ask = server(options('none'), { files: { etag: true } })
    const tag = async (headers: Record<string, string>): Promise<string> =>
      (await ask('/about', headers)).headers.get('etag') ?? ''
    const [es, de] = [await tag(spanish), await tag(saved)]
    expect(es).toMatch(/^W\/"[\w-]+-es"$/)
    expect(de).toBe(es.replace('-es"', '-de"'))
    const same = await ask('/about', { ...spanish, 'if-none-match': es })
    expect([same.status, varies(same.headers)]).toEqual([304, ['Cookie', 'Accept-Language']])
    expect((await ask('/about', { ...saved, 'if-none-match': es })).file).toBe('about.de.html')
  })

  test('the page’s rules count for it, and a page left out stays out', async () => {
    const headers = [{ path: '/about', set: { 'x-about': '1' } }]
    const ask = server(options('none'), {
      files: { headers },
      routes: { exclude: [{ path: '/docs' }] },
    })
    const r = await ask('/about', spanish)
    expect([r.file, r.headers.get('x-about')]).toEqual(['about.es.html', '1'])
    expect((await ask('/docs/intro', spanish)).status).toBe(404)
  })
})
