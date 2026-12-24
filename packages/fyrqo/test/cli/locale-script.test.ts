import { describe, expect, test } from 'bun:test'
import { type I18nConfig, resolveI18n } from '../../src/cli/config.ts'
import { appI18nOptions, staticLocaleScript } from '../../src/cli/i18n/index.ts'
import { resolveLocale, staticPages } from '../../src/i18n/resolve.ts'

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
  agent?: string
}

const app = (config: Partial<I18nConfig>) =>
  resolveI18n('/app', { source: 'en', locales: ['en', 'es', 'de'], routing: 'none', ...config })

/** The script of an app, as a function of what it reads. */
const load = async (config: Partial<I18nConfig>): Promise<Function> =>
  new Function(
    'document',
    'location',
    'history',
    'navigator',
    'setTimeout',
    await staticLocaleScript(app(config), 300),
  )

/** Where the script leads: to another file, or to an address for the one that is open. */
function run(script: Function, v: Visit): { opens: string } | { shows: string } {
  const { pathname, search, hash } = new URL(v.at, 'https://acme.dev')
  let opens: string | undefined
  let shows = v.at
  script(
    {
      documentElement: { lang: v.lang, dataset: { fyrqoPage: v.page }, style: {} },
      cookie: v.cookie ?? '',
    },
    { pathname, search, hash, replace: (to: string) => (opens = to) },
    { state: null, replaceState: (_state: unknown, _title: string, to: string) => (shows = to) },
    { languages: v.asks ?? ['en-US'], userAgent: v.agent ?? '' },
    () => 0,
  )
  return opens === undefined ? { shows } : { opens }
}
const visit = async (v: Visit, config: Partial<I18nConfig> = {}) => run(await load(config), v)

describe('the script that opens a page’s file in the reader’s language', () => {
  const about = { at: '/about?x=1#team', page: '/about', lang: 'en' }
  const es = { page: '/about', lang: 'es', asks: ['es-MX', 'en'] }

  test('opens the file and shows it at the page’s own address', async () => {
    expect(await visit({ ...about, asks: ['es-MX', 'en'] })).toEqual({
      opens: '/about.es.html?x=1#team',
    })
    expect(await visit({ ...es, at: '/about.es.html?x=1#team' })).toEqual({
      shows: '/about?x=1#team',
    })
    // A host that leaves the ending out.
    expect(await visit({ ...es, at: '/about.es' })).toEqual({ shows: '/about' })
    const home = { page: '/', asks: ['es'] }
    expect(await visit({ ...home, at: '/', lang: 'en' })).toEqual({ opens: '/index.es.html' })
    expect(await visit({ ...home, at: '/index.es.html', lang: 'es' })).toEqual({ shows: '/' })
    // `trailingSlash: 'always'`.
    const slash = { page: '/about/', asks: ['es'] }
    expect(await visit({ ...slash, at: '/about/', lang: 'en' })).toEqual({
      opens: '/about.es.html',
    })
    expect(await visit({ ...slash, at: '/about.es.html', lang: 'es' })).toEqual({
      shows: '/about/',
    })
  })

  test('leads from a file in another language to the page, for the source to its plain name', async () => {
    expect(await visit({ ...es, at: '/about.es.html#team', asks: ['en'] })).toEqual({
      opens: '/about#team',
    })
    expect(await visit({ ...es, at: '/about.es.html', cookie: 'fyrqo-locale=en' })).toEqual({
      opens: '/about',
    })
    expect(await visit({ ...es, at: '/about.es.html', asks: ['de'] })).toEqual({
      opens: '/about.de.html',
    })
    // A language the site doesn't have.
    expect(await visit({ ...es, at: '/about.es.html', asks: ['fr'] })).toEqual({ opens: '/about' })
  })

  test('leaves a page alone that is right, that names no page, or whose file is not what its name says', async () => {
    expect(await visit(about)).toEqual({ shows: about.at })
    expect(await visit({ at: '/nope', lang: 'en', asks: ['es'] })).toEqual({ shows: '/nope' })
    for (const at of ['/about.es.html', '/about.es'])
      expect(await visit({ ...about, at, asks: ['es'] })).toEqual({ shows: at })
    expect(await visit({ ...es, at: '/about', asks: ['en'] })).toEqual({ shows: '/about' })
  })

  test('chooses as a server does: the address, then the detectors in their order', async () => {
    const cookie = 'theme=dark; fyrqo-locale=de'
    const asks = ['es']
    expect(await visit({ ...about, asks, cookie })).toEqual({ opens: '/about.de.html?x=1#team' })
    const header = { detect: ['url', 'header', 'cookie'] } satisfies Partial<I18nConfig>
    expect(await visit({ ...about, asks, cookie }, header)).toEqual({
      opens: '/about.es.html?x=1#team',
    })
    const query = { routing: 'query' } as const
    expect(await visit({ ...about, at: '/about?lang=es', cookie }, query)).toEqual({
      opens: '/about.es.html?lang=es',
    })
    expect(await visit({ ...es, at: '/about.es.html?lang=en', cookie }, query)).toEqual({
      opens: '/about?lang=en',
    })
    // A crawler reads the page that is at the address: its browser's languages say nothing.
    const crawler = { ...about, asks, agent: 'Mozilla/5.0 (compatible; Googlebot/2.1)' }
    expect(await visit(crawler)).toEqual({ shows: about.at })
    expect(await visit({ ...crawler, at: '/about?lang=es' }, query)).toEqual({
      opens: '/about.es.html?lang=es',
    })
    expect(await visit(crawler, { crawlers: ['Acme'] })).toEqual({
      opens: '/about.es.html?x=1#team',
    })
    expect(await visit({ ...crawler, agent: 'acme/1' }, { crawlers: ['Acme'] })).toEqual({
      shows: about.at,
    })
    // Only the languages the page is published in, however its address is written.
    const pages = { pages: { '/about': { locales: ['en', 'de'] } } }
    expect(await visit({ ...about, asks }, pages)).toEqual({ shows: about.at })
    expect(await visit({ ...about, asks: ['es', 'de'] }, pages)).toEqual({
      opens: '/about.de.html?x=1#team',
    })
  })

  test('opens for every request the file a server sends', async () => {
    const paths = ['/', '/about', '/legal', '/caf%C3%A9', '/a.html', '/releases/1.2']
    const searches = ['', '?x=1', '?lang=es', '?lang=xx', '?x=1&lang=de']
    const cookies = [
      '',
      'fyrqo-locale=de',
      'a=b; fyrqo-locale=es',
      'fyrqo-locale=xx',
      'fyrqo-locale=%',
    ]
    const languages = [['en-US', 'en'], ['es-MX', 'en'], ['fr', 'de-AT'], ['fr'], ['ca'], []]
    const visitors = ['Chrome/159.0.0.0', 'Googlebot/2.1; Chrome/159.0.0.0'].flatMap((agent) =>
      languages.map((asks) => ({ agent, asks })),
    )
    const pages = { '/legal': { locales: ['en', 'de'] }, '/café': { locales: ['en', 'es'] } }
    const wrong: string[] = []
    let compared = 0
    for (const routing of ['query', 'none'] as const)
      for (const detect of [
        ['url', 'cookie', 'header'],
        ['url', 'header', 'cookie'],
        ['url', 'cookie'],
        ['url'],
      ] satisfies I18nConfig['detect'][]) {
        const config = { routing, detect, pages, aliases: { ca: 'es' } }
        const script = await load(config)
        const server = appI18nOptions(app(config), {}, {}, undefined)
        for (const path of paths)
          for (const search of searches)
            for (const cookie of cookies)
              for (const { agent, asks } of visitors) {
                const { locale, notFound } = resolveLocale(server, {
                  url: `https://acme.dev${path}${search}`,
                  cookie,
                  acceptLanguage: asks.map((tag, i) => `${tag};q=${1 - i / 10}`).join(),
                  userAgent: agent,
                })
                // The address names a language the page is not published in: a 404, which a file host cannot answer.
                if (notFound) continue
                compared++
                // The host answers with the source's file.
                const visited = run(script, {
                  at: path + search,
                  page: path,
                  lang: 'en',
                  asks,
                  cookie,
                  agent,
                })
                const opened = 'opens' in visited ? visited.opens : ''
                const file = staticPages(server, path).find((made) =>
                  made.file.includes(`.${locale}.`),
                )
                const want = locale === 'en' ? '' : `/${file?.file}${search}`
                if (decodeURIComponent(opened) !== want)
                  wrong.push(
                    `${routing} ${detect} ${path}${search} ${cookie} ${asks} ${agent}: ${opened}, not ${want}`,
                  )
              }
      }
    expect(wrong).toEqual([])
    expect(compared).toBe(13_920)
  })
})
