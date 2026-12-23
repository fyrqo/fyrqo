import { describe, expect, test } from 'bun:test'
import { type I18nConfig, resolveI18n } from '../../src/cli/config.ts'
import { staticLocaleScript } from '../../src/cli/i18n/index.ts'

// The head script of a prerendered page whose languages are files beside one another, run on what it reads of a
// browser. `e2e/locale-files.test.ts` walks a built site in a real one.

interface Visit {
  /** The address the file came from. */
  at: string
  /** The page the file says it is, and its language. */
  page?: string
  lang: string
  /** The browser's languages and cookies. */
  asks?: string[]
  cookie?: string
}

/** Where the script leads: to another file, or to an address for the one that is open. */
function visit(v: Visit, config: Partial<I18nConfig> = {}): { opens: string } | { shows: string } {
  const { pathname, search, hash } = new URL(v.at, 'https://acme.dev')
  const i18n: I18nConfig = {
    source: 'en',
    locales: ['en', 'es', 'de'],
    routing: 'none',
    ...config,
  }
  let opens: string | undefined
  let shows = v.at
  new Function(
    'document',
    'location',
    'history',
    'navigator',
    'setTimeout',
    staticLocaleScript(resolveI18n('/app', i18n), 300),
  )(
    {
      documentElement: { lang: v.lang, dataset: { fyrqoPage: v.page }, style: {} },
      cookie: v.cookie ?? '',
    },
    { pathname, search, hash, replace: (to: string) => (opens = to) },
    { state: null, replaceState: (_state: unknown, _title: string, to: string) => (shows = to) },
    { languages: v.asks ?? ['en-US'] },
    () => 0,
  )
  return opens === undefined ? { shows } : { opens }
}

describe('the script that opens a page’s file in the reader’s language', () => {
  const about = { at: '/about?x=1#team', page: '/about', lang: 'en' }
  const es = { page: '/about', lang: 'es', asks: ['es-MX', 'en'] }

  test('opens the file and shows it at the page’s own address', () => {
    expect(visit({ ...about, asks: ['es-MX', 'en'] })).toEqual({ opens: '/about.es.html?x=1#team' })
    expect(visit({ ...es, at: '/about.es.html?x=1#team' })).toEqual({ shows: '/about?x=1#team' })
    // A host that leaves the ending out.
    expect(visit({ ...es, at: '/about.es' })).toEqual({ shows: '/about' })
    const home = { page: '/', asks: ['es'] }
    expect(visit({ ...home, at: '/', lang: 'en' })).toEqual({ opens: '/index.es.html' })
    expect(visit({ ...home, at: '/index.es.html', lang: 'es' })).toEqual({ shows: '/' })
    // `trailingSlash: 'always'`.
    const slash = { page: '/about/', asks: ['es'] }
    expect(visit({ ...slash, at: '/about/', lang: 'en' })).toEqual({ opens: '/about.es.html' })
    expect(visit({ ...slash, at: '/about.es.html', lang: 'es' })).toEqual({ shows: '/about/' })
  })

  test('leads from a file in another language to the page, for the source to its plain name', () => {
    expect(visit({ ...es, at: '/about.es.html#team', asks: ['en'] })).toEqual({
      opens: '/about#team',
    })
    expect(visit({ ...es, at: '/about.es.html', cookie: 'fyrqo-locale=en' })).toEqual({
      opens: '/about',
    })
    expect(visit({ ...es, at: '/about.es.html', asks: ['de'] })).toEqual({
      opens: '/about.de.html',
    })
    // A language the site doesn't have.
    expect(visit({ ...es, at: '/about.es.html', asks: ['fr'] })).toEqual({ opens: '/about' })
  })

  test('leaves a page alone that is right, that names no page, or whose file is not what its name says', () => {
    expect(visit(about)).toEqual({ shows: about.at })
    expect(visit({ at: '/nope', lang: 'en', asks: ['es'] })).toEqual({ shows: '/nope' })
    for (const at of ['/about.es.html', '/about.es'])
      expect(visit({ ...about, at, asks: ['es'] })).toEqual({ shows: at })
    expect(visit({ ...es, at: '/about', asks: ['en'] })).toEqual({ shows: '/about' })
  })

  test('chooses as a server does: the address, then the detectors in their order', () => {
    const cookie = 'theme=dark; fyrqo-locale=de'
    const asks = ['es']
    expect(visit({ ...about, asks, cookie })).toEqual({ opens: '/about.de.html?x=1#team' })
    const header = { detect: ['url', 'header', 'cookie'] } satisfies Partial<I18nConfig>
    expect(visit({ ...about, asks, cookie }, header)).toEqual({ opens: '/about.es.html?x=1#team' })
    const query = { routing: 'query' } as const
    expect(visit({ ...about, at: '/about?lang=es', cookie }, query)).toEqual({
      opens: '/about.es.html?lang=es',
    })
    expect(visit({ ...es, at: '/about.es.html?lang=en', cookie }, query)).toEqual({
      opens: '/about?lang=en',
    })
    // Only the languages the page is published in.
    const pages = { pages: { '/about': { locales: ['en', 'de'] } } }
    expect(visit({ ...about, asks }, pages)).toEqual({ shows: about.at })
    expect(visit({ ...about, asks: ['es', 'de'] }, pages)).toEqual({
      opens: '/about.de.html?x=1#team',
    })
  })
})
