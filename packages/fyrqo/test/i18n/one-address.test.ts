import '../dom/setup.ts'
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { renderToString, SSRNode } from '#server/runtime'
import { hydrate } from '../../src/dom/index.ts'
import type { FileRules } from '../../src/i18n/choose.ts'
import { readersPage } from '../../src/i18n/files.ts'
import type { I18nConfig } from '../../src/i18n/index.ts'
import { type Component, islands, press } from '../dom/islands.ts'

// Pages with one address for all their languages (`query` and `none` routing), as the client router and the switch
// change them in the browser. `e2e/locale-files.test.ts` walks a built site in a real one.
const g = globalThis as Record<string | symbol, unknown>
const SWAP = Symbol.for('fyrqo.swap')
const NAV = Symbol.for('fyrqo.navigation')
const real = globalThis.fetch
const before = location.href

const { load: compiled } = islands('language-switch')

let copies = 0
/** `fyrqo/i18n` as an app with this routing loads it, on a page in Spanish. */
async function load(routing: 'query' | 'none', more: Partial<I18nConfig> = {}) {
  g.__FYRQO_I18N__ = {
    source: 'en',
    locales: ['en', 'es', 'de'].map((code) => ({ code, name: code, dir: 'ltr' })),
    routing,
    ...(routing === 'query' ? { queryParam: 'lang' } : {}),
    cookie: { name: 'fyrqo-locale', maxAge: 60 },
    switch: 'swap',
    ...more,
  }
  document.documentElement.lang = 'es'
  // A copy of its own for each.
  const copy = `../../src/i18n/index.ts?one-address-${copies++}`
  const i18n = (await import(copy)) as typeof import('../../src/i18n/index.ts')
  delete g.__FYRQO_I18N__
  g.__FYRQO_I18N_FILES__ = { ...rules, ...(routing === 'query' ? { param: 'lang' } : {}) }
  return { i18n }
}

const html = (lang: string, page?: string): string =>
  `<!doctype html><html lang="${lang}"${page ? ` data-fyrqo-page="${page}"` : ''}><head></head><body><p>${lang}</p></body></html>`

/** The host's files by address, and what was asked of it. */
let files: Record<string, string> = {}
let asked: string[] = []
beforeEach(() => {
  asked = []
  files = {}
  for (const page of ['/about', '/index'])
    for (const code of ['es', 'de'])
      files[`${page}.${code}.html`] = html(code, page === '/index' ? '/' : page)
  files['/about'] = html('en', '/about')
  files['/'] = html('en', '/')
  globalThis.fetch = (async (address: string) => {
    asked.push(address)
    const text = files[address.replace(/[?#].*/, '')]
    return new Response(text ?? 'Not found', {
      status: text ? 200 : 404,
      headers: { 'content-type': 'text/html' },
    })
  }) as typeof fetch
})
const choose = (code: string): void => {
  // biome-ignore lint/suspicious/noDocumentCookie: what the reader chose before
  document.cookie = `fyrqo-locale=${code};path=/;max-age=${code ? 60 : -1}`
}
const { languages } = navigator
/** The browser's languages. */
const speaks = (...tags: readonly string[]): void => {
  Object.defineProperty(navigator, 'languages', { value: tags, configurable: true })
}
afterEach(() => {
  globalThis.fetch = real
  choose('')
  speaks(...languages)
  delete g[NAV]
  history.replaceState(null, '', before)
})
afterAll(() => {
  delete g[SWAP]
  delete g.__FYRQO_I18N_FILES__
  document.documentElement.lang = 'en'
})

/** What the build writes of the app's options for the browser. */
const rules: FileRules = {
  source: 'en',
  codes: ['en', 'es', 'de'],
  pages: [],
  cookie: 'fyrqo-locale',
  detect: ['cookie', 'header'],
  crawlers: [],
}

/** The page that is put in when the host answered `address` with `sent`: its language, and the files asked for. */
async function put(
  sent: string,
  address: string,
  more: Partial<FileRules> = {},
): Promise<string[]> {
  g.__FYRQO_I18N_FILES__ = { ...rules, ...more }
  const next = new DOMParser().parseFromString(sent, 'text/html')
  asked = []
  await readersPage(next, new URL(address, 'https://acme.dev'), async (file) => {
    const res = await fetch(file)
    return { res, html: await res.text() }
  })
  expect(next.body.textContent).toBe(next.documentElement.lang)
  return [next.documentElement.lang, ...asked]
}

describe('a page that comes in another language than the reader’s', () => {
  test('is replaced by its file in theirs', async () => {
    choose('de')
    expect(await put(html('en', '/about'), '/about')).toEqual(['de', '/about.de.html'])
    expect(await put(html('en', '/'), '/')).toEqual(['de', '/index.de.html'])
    // `trailingSlash: 'always'`.
    expect(await put(html('en', '/about/'), '/about/')).toEqual(['de', '/about.de.html'])
    // The source's is the page itself: this one was fetched ahead, before the switch.
    choose('en')
    expect(await put(html('es', '/about'), '/about')).toEqual(['en', '/about'])
  })

  test('theirs is what the address names, then what the detectors say: never the one on screen', async () => {
    document.documentElement.lang = 'es'
    const query = { param: 'lang' }
    choose('de')
    const about = html('en', '/about')
    expect(await put(about, '/about?lang=es', query)).toEqual(['es', '/about.es.html'])
    expect(await put(about, '/about?lang=xx', query)).toEqual(['de', '/about.de.html'])
    // The browser's languages come before the saved one.
    speaks('es-MX')
    expect(await put(about, '/about', { detect: ['header', 'cookie'] })).toEqual([
      'es',
      '/about.es.html',
    ])
    choose('')
    speaks('fr', 'de-AT')
    expect(await put(about, '/about')).toEqual(['de', '/about.de.html'])
    // Back from a link that named Spanish: a page load shows them English.
    speaks('en-US')
    expect(await put(about, '/about', query)).toEqual(['en'])
  })

  test('stays when nothing better is there', async () => {
    const pages: FileRules['pages'] = [['^/legal$', ['en', 'de']]]
    choose('es')
    // In their language, rendered for them by a server, or not published in it.
    expect(await put(html('es', '/about'), '/about')).toEqual(['es'])
    expect(await put(html('en'), '/about')).toEqual(['en'])
    expect(await put(html('en', '/legal'), '/legal', { pages })).toEqual(['en'])
    // Without the file, and with one that is not what its name says.
    delete files['/about.es.html']
    expect(await put(html('en', '/about'), '/about')).toEqual(['en', '/about.es.html'])
    files['/about.es.html'] = html('en', '/about')
    expect(await put(html('en', '/about'), '/about')).toEqual(['en', '/about.es.html'])
  })
})

describe('the switch on such a page', () => {
  test('asks the router for the same address in place of the open one', async () => {
    const calls: [string, object?][] = []
    g[NAV] = {
      go: async (url: string, o: object) => void calls.push([url, o]),
      drop: () => void calls.push(['the pages fetched ahead go']),
    }
    history.replaceState(null, '', '/about?x=1#team')
    await (await load('none')).i18n.setLocale('de')
    await (await load('query')).i18n.setLocale('de')
    expect(calls).toEqual([
      ['the pages fetched ahead go'],
      ['/about?x=1#team', { type: 'code', replace: true }],
      ['the pages fetched ahead go'],
      ['/about?x=1&lang=de#team', { type: 'code', replace: false }],
    ])
  })

  test('without the router: the file is swapped in, and the address stays', async () => {
    const { i18n } = await load('none')
    history.replaceState(null, '', '/about#team')
    const entries = history.length
    await i18n.setLocale('de')
    expect(asked).toEqual(['/about#team', '/about.de.html'])
    expect([document.documentElement.lang, i18n.locale()]).toEqual(['de', 'de'])
    expect([location.pathname + location.hash, history.length]).toEqual(['/about#team', entries])
  })

  test('without the router: the file’s shadow roots come with it', async () => {
    const { i18n } = await load('none')
    history.replaceState(null, '', '/about')
    files['/about.de.html'] = html('de', '/about').replace(
      '</p>',
      '</p><div class="card"><template shadowrootmode="open"><i>Karte</i></template></div>',
    )
    await i18n.setLocale('de')
    expect(document.querySelector('.card')?.shadowRoot?.textContent).toBe('Karte')
  })

  test('keeps the state of an island, whose children come in the other language', async () => {
    const source = `import { signal } from 'fyrqo'
export function Panel(props) {
  'use island'
  const count = signal(0)
  return <section><button onDblClick={() => count.value++}>{count.value}</button>{props.children}</section>
}`
    const [server, browser] = [await compiled(source, 'ssr'), await compiled(source, 'dom')]
    const ctx = { resolveIsland: () => '/island.js', islands: [], dev: false }
    const page = (lang: string) =>
      html(lang, '/about').replace(/<p>.*<\/p>/, (p) =>
        renderToString(() => (server.Panel as Component)({ children: new SSRNode(p) }), ctx),
      )
    const { i18n } = await load('none')
    history.replaceState(null, '', '/about')
    document.body.innerHTML = page('es').replace(/^.*<body>|<\/body>.*$/g, '')
    const island = document.querySelector('fyrqo-island') as HTMLElement
    hydrate(() => (browser.__fi_Panel as Component)(JSON.parse(island.dataset.p ?? '')), island)
    press(island.querySelector('button'))
    files['/about.de.html'] = page('de')
    await i18n.setLocale('de')
    expect(document.querySelector('fyrqo-island') === island).toBe(true)
    expect(island.textContent).toBe('1de')
    press(island.querySelector('button'))
    expect(island.textContent).toBe('2de')
  })

  test('without the router: a page that cannot be put in is loaded', async () => {
    const reload = spyOn(location, 'reload').mockImplementation(() => {})
    const refused = spyOn(Range.prototype, 'createContextualFragment').mockImplementation(() => {
      throw new TypeError('refused')
    })
    files['/about.de.html'] = html('de', '/about').replace('</p>', '</p><script>1</script>')
    try {
      const { i18n } = await load('none')
      history.replaceState(null, '', '/about#team')
      await i18n.setLocale('de')
      expect(reload).toHaveBeenCalledTimes(1)
    } finally {
      reload.mockRestore()
      refused.mockRestore()
    }
  })

  test('with `switch: reload`, and where the page cannot be fetched, the browser loads it, also at a place in it', async () => {
    const reload = spyOn(location, 'reload').mockImplementation(() => {})
    const assign = spyOn(location, 'assign').mockImplementation(() => {})
    try {
      for (const [how, page] of [
        ['reload', '/about'],
        ['swap', '/not-there'],
      ] as const) {
        const { i18n } = await load('none', { switch: how })
        for (const place of ['#team', '']) {
          history.replaceState(null, '', page + place)
          await i18n.setLocale('de')
          expect([reload.mock.calls.length, assign.mock.calls]).toEqual([1, []])
          reload.mockClear()
        }
      }
    } finally {
      reload.mockRestore()
      assign.mockRestore()
    }
  })
})
