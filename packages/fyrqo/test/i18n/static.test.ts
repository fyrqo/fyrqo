import { describe, expect, test } from 'bun:test'
import { indexingReport } from '#adapters/utils/report'
import type { I18nOptions } from '#spec'
import { prefixRoot, sitemap, staticPages } from '../../src/i18n/static.ts'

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
      options('prefix-except-source', 'https://example.org'),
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
  const { report, excluded } = indexingReport(o)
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
