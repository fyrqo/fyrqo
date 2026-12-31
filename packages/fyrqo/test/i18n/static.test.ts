import { describe, expect, test } from 'bun:test'
import { indexingReport } from '#adapters/utils/report'
import { resolveHeaders } from '#config/headers'
import { hostPaths } from '#config/paths'
import type { I18nOptions } from '#spec'
import { pageAt } from '../../src/i18n/resolve.ts'
import {
  localizedPatterns,
  localizedRules,
  pageAddresses,
  prefixRoot,
  sitemap,
  staticPages,
} from '../../src/i18n/static.ts'

const plural = { categories: ['one', 'other'], expr: 'n == 1 ? 0 : 1' }

const options = (routing: I18nOptions['routing'], site?: string): I18nOptions => ({
  source: 'en',
  locales: [
    { code: 'en', name: 'English', dir: 'ltr', og: 'en_US', plural },
    { code: 'es', name: 'Español', dir: 'ltr', og: 'es_ES', plural },
  ],
  routing,
  domains: { 'acme.dev': 'en', 'acme.es': 'es' },
  queryParam: 'lang',
  detect: ['url'],
  cookie: false,
  catalogs: {},
  ...(site ? { site } : {}),
})

describe('static output', () => {
  test('warns on a source URL in localized metadata without printing query values', () => {
    const warnings: string[] = []
    const { report } = indexingReport(
      { i18n: options('prefix-except-source', 'https://example.org') },
      undefined,
      (m) => warnings.push(m),
    )
    report?.rendered(
      '/es/page?key=private',
      true,
      '<link href="/page" rel="canonical"><meta property="og:url" content="https://example.org/page"></head>',
    )
    report?.rendered(
      '/es/page',
      true,
      '<link rel="canonical" href="/es/page/"><meta property="og:url" content="https://example.org/es/page"></head>',
    )
    expect(warnings).toHaveLength(2)
    expect(warnings[0]).toContain('canonical')
    expect(warnings[1]).toContain('og:url')
    expect(warnings.join('')).not.toContain('private')
  })

  test('no warning for the second address of the source’s home page, or for a page on its own domain', () => {
    const warnings: string[] = []
    const home = '<link rel="canonical" href="https://example.org/"></head>'
    const negotiated = options('prefix-except-source', 'https://example.org')
    const { report } = indexingReport(
      { i18n: { ...negotiated, detect: ['url', 'header'] } },
      undefined,
      (m) => warnings.push(m),
    )
    for (const address of staticPages({ ...negotiated, detect: ['url', 'header'] }, '/'))
      if (address.url !== '/es') report?.rendered(address.url, true, home)
    const domains = indexingReport(
      { i18n: options('domain', 'https://acme.dev') },
      undefined,
      (m) => warnings.push(m),
    )
    domains.report?.rendered(
      'http://acme.es/page',
      true,
      '<link rel="canonical" href="https://acme.es/page"></head>',
    )
    expect(warnings).toEqual([])
    report?.rendered('/en', true, home.replace('org/', 'org/es'))
    expect(warnings).toHaveLength(1)
  })

  test('prefix routing: a root page that opens the source’s', () => {
    expect(prefixRoot(options('prefix'), ['/en', '/es'])?.html).toContain(
      '<meta http-equiv="refresh" content="0;url=/en">',
    )
    expect(prefixRoot(options('prefix'), ['/es'])).toBeUndefined()
    expect(prefixRoot(options('prefix-except-source'), ['/', '/es'])).toBeUndefined()
  })

  test('sitemap: every page in every locale, with alternates', () => {
    const map = sitemap(options('prefix-except-source', 'https://acme.dev'), [
      '/',
      '/es',
      '/about',
      '/es/about',
    ]) as string
    expect(map.match(/<url>/g)).toHaveLength(4)
    expect(map).toContain(
      '<url><loc>https://acme.dev/es/about</loc><xhtml:link rel="alternate" hreflang="en" href="https://acme.dev/about"/><xhtml:link rel="alternate" hreflang="es" href="https://acme.dev/es/about"/><xhtml:link rel="alternate" hreflang="x-default" href="https://acme.dev/about"/></url>',
    )
    expect(sitemap(options('query', 'https://acme.dev'), ['/a?x=1&y=2'])).toContain(
      '<loc>https://acme.dev/a?lang=es</loc>',
    )
    expect(sitemap(options('domain', 'https://acme.dev'), ['/'])).toContain(
      '<loc>https://acme.es/</loc>',
    )
    expect(sitemap(options('prefix'), ['/en'])).toBeUndefined()
    expect(sitemap(options('none', 'https://acme.dev'), ['/'])).toBeUndefined()
    expect(sitemap(options('prefix', 'https://acme.dev'), [])).toBeUndefined()
  })

  test("with trailingSlash 'always', the root page and the sitemap name addresses that answer", () => {
    const root = prefixRoot(options('prefix'), ['/en', '/es'], 'always')?.html
    expect(root).toContain('content="0;url=/en/"><link rel="canonical" href="/en/">')
    expect(root).not.toMatch(/\/en["<]/)
    const site = 'https://acme.dev'
    const named = (routing: I18nOptions['routing'], mode: 'always' | 'never') =>
      [
        ...(sitemap(options(routing, site), ['/', '/about'], undefined, mode) ?? '').matchAll(
          /<loc>([^<]*)/g,
        ),
      ].map((m) => m[1])
    expect(named('prefix', 'always')).toEqual([
      `${site}/en/`,
      `${site}/es/`,
      `${site}/en/about/`,
      `${site}/es/about/`,
    ])
    expect(named('prefix', 'never')).toEqual([
      `${site}/en`,
      `${site}/es`,
      `${site}/en/about`,
      `${site}/es/about`,
    ])
    expect(named('domain', 'always')).toEqual([
      `${site}/`,
      'https://acme.es/',
      `${site}/about/`,
      'https://acme.es/about/',
    ])
    expect(named('query', 'always')).toEqual([
      `${site}/?lang=en`,
      `${site}/?lang=es`,
      `${site}/about/?lang=en`,
      `${site}/about/?lang=es`,
    ])
  })

  test('staticPages is the shared rule', () => {
    expect(staticPages(options('prefix-except-source'), '/about').map((p) => p.file)).toEqual([
      'about.html',
      'es/about.html',
    ])
  })
})

test('a sitemap omits noindex variants, honours page rules and retains explicit link exclusions only on links', () => {
  const o: I18nOptions = {
    ...options('prefix', 'https://acme.dev'),
    unlocalized: ['/guide'],
    pages: [
      { path: '/admin/**', index: false },
      { path: '/guide', alternates: false, locales: ['es'] },
    ],
  }
  const { report, excluded } = indexingReport({ i18n: o })
  report?.rendered('/es/news/', true, '<head><meta content="follow, NOINDEX" name="robots"></head>')
  report?.rendered('/en/news', true, '<head><script>const ignored="noindex"</script></head>')
  const map = sitemap(o, ['/admin/home', '/guide', '/news'], excluded)
  expect(map).not.toContain('/admin')
  expect(map).not.toContain('/es/news')
  expect(map).toContain('/en/news')
  expect(map).toContain('<loc>https://acme.dev/es/guide</loc></url>')
  expect(map).not.toContain('/en/guide')
  expect(staticPages(o, '/guide')).toEqual([{ url: '/es/guide', file: 'es/guide.html' }])
})

describe('path rules for a host that serves the files itself', () => {
  const slugs = {
    '/pricing': '/precios',
    '/docs/api': '/documentacion/interfaz',
    '/docs/[...path]': '/documentacion/[...path]',
    '/blog/about': '/blog/acerca',
  }
  const translated = (routing: I18nOptions['routing']): I18nOptions => ({
    ...options(routing),
    detect: ['url', 'cookie'],
    cookie: { name: 'lang', maxAge: 60 },
    ...(routing === 'query' || routing === 'none' ? {} : { pathTranslations: { es: slugs } }),
  })
  const rule = (path: string) => ({ path, set: { 'x-rule': path } })
  const paths = (routing: I18nOptions['routing'], path: string, pages: string[]): string[] =>
    localizedRules([rule(path)], translated(routing), pages).map((r) => r.path)

  test('the addresses a page is served at name the page they are of', () => {
    const at = (routing: I18nOptions['routing'], path: string) =>
      pageAddresses(translated(routing), path)
    expect(at('prefix', '/pricing')).toEqual(['/en/pricing', '/es/precios'])
    // `/` opens in the reader's language, so the source's page has an address of its own.
    expect(at('prefix-except-source', '/')).toEqual(['/', '/en', '/es'])
    expect(at('domain', '/pricing')).toEqual(['/pricing', '/precios'])
    for (const routing of ['query', 'none'] as const) {
      expect(at(routing, '/a/b')).toEqual(['/a/b', '/a/b.es.html', '/a/b.es'])
      expect(at(routing, '/')).toEqual(['/', '/index.es.html', '/index.es'])
      expect(pageAt(translated(routing), '/index.es')).toEqual({ path: '/', locale: 'es' })
    }
    expect(at('query', '/%C3%BCber')).toEqual(['/%C3%BCber', '/%C3%BCber.es.html', '/%C3%BCber.es'])
  })

  test('a rule is followed by those for its pages in the other languages, and only those', () => {
    const pages = ['/', '/pricing', '/docs/api', '/docs/a/b', '/team']
    const local = 'prefix-except-source'
    expect(paths(local, '/pricing', pages)).toEqual(['/pricing', '/es/precios'])
    expect(paths(local, '/docs', pages)).toEqual(['/docs', '/es/documentacion'])
    expect(paths(local, '/docs/*', pages)).toEqual(['/docs/*', '/es/documentacion/*'])
    expect(paths(local, '/docs/api', pages)).toEqual(['/docs/api', '/es/documentacion/interfaz'])
    expect(paths(local, '/docs/**/b', pages)).toEqual(['/docs/**/b', '/es/documentacion/**/b'])
    expect(paths(local, '/te*', pages)).toEqual(['/te*', '/es/te*'])
    expect(paths('prefix', '/team', pages)).toEqual(['/team', '/en/team', '/es/team'])
    expect(paths('domain', '/pricing', pages)).toEqual(['/pricing', '/precios'])
    expect(paths('query', '/pricing', pages)).toEqual([
      '/pricing',
      '/pricing.es.html',
      '/pricing.es',
    ])
    // Every path already, a page that is no file, or no page at all.
    for (const path of ['/', '/*', '/missing', '/images'])
      expect(paths(local, path, pages)).toEqual([path])
    // A page's address in a build's list counts as the page.
    expect(paths(local, '/pricing', ['/es/precios'])).toEqual(['/pricing', '/es/precios'])
  })

  test('no rule reaches a page its own does not name', () => {
    // `/blog/about` has a translation of its own; the post called `about-us` keeps its name.
    const pages = ['/blog/about', '/blog/about-us', '/blog/x', '/documentacion/y', '/precios/x']
    expect(paths('prefix-except-source', '/blog/about', pages)).toEqual([
      '/blog/about',
      '/es/blog/acerca',
    ])
    // Two sections may have the same name in a language: `/es/precios/x` is no page of `/pricing`'s.
    const near = localizedRules([rule('/pricing')], translated('prefix'), [...pages, '/pricing'])
    expect(near.slice(1)).toEqual([
      { ...rule('/pricing'), path: '/en/pricing' },
      { ...rule('/pricing'), path: '/es/precios', exact: true },
    ])
    expect(hostPaths(near.at(-1) ?? '')).toEqual(['/es/precios'])
    // On its own host a translated address may be another page's: that page keeps its headers.
    const clash = { ...translated('domain'), pathTranslations: { es: { '/a': '/b', '/b': '/c' } } }
    expect(localizedRules([rule('/a')], clash, ['/a', '/b']).map((r) => r.path)).toEqual(['/a'])
    // At every address a host sends what the rules say of its page.
    const rules = ['/pricing', '/docs', '/docs/*', '/blog/*', '/**/b', '/precios'].map(
      (path, i) => ({
        path,
        set: { [`x-${i}`]: '1' },
      }),
    )
    const all = [...pages, '/', '/pricing', '/docs/api', '/docs/a/b']
    for (const routing of ['prefix', 'prefix-except-source', 'query', 'none'] as const) {
      const o = translated(routing)
      const local = localizedRules(rules, o, all)
      for (const path of all)
        for (const address of pageAddresses(o, path))
          expect([address, ...resolveHeaders(local, address).keys()]).toEqual([
            address,
            ...resolveHeaders(rules, path).keys(),
          ])
    }
  })

  test('the order of the rules stays: a later one has the last word in every language', () => {
    const rules = [
      { path: '/docs', set: { 'X-Frame-Options': 'DENY' } },
      { path: '/docs/api', remove: ['X-Frame-Options'] },
    ]
    const all = localizedRules(rules, translated('prefix-except-source'), ['/docs/api', '/docs/x'])
    expect(all.map((r) => r.path)).toEqual([
      '/docs',
      '/es/documentacion',
      '/docs/api',
      '/es/documentacion/interfaz',
    ])
    expect(resolveHeaders(all, '/es/documentacion/x').get('x-frame-options')).toBe('DENY')
    expect(resolveHeaders(all, '/es/documentacion/interfaz').get('x-frame-options')).toBeNull()
  })

  test('route patterns as the addresses of every language spell them', () => {
    const patterns = ['/', '/pricing', '/docs/[...path]']
    expect(localizedPatterns(translated('prefix-except-source'), patterns)).toEqual([
      ...patterns,
      '/en',
      '/en/pricing',
      '/en/docs/[...path]',
      '/es',
      '/es/pricing',
      '/es/precios',
      '/es/docs/[...path]',
      '/es/documentacion/[...path]',
    ])
    expect(localizedPatterns(translated('domain'), patterns)).toEqual([
      ...patterns,
      '/precios',
      '/documentacion/[...path]',
    ])
    expect(localizedPatterns(translated('query'), patterns)).toEqual(patterns)
  })
})
