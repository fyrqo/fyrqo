import '../dom/setup.ts'
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { renderToString, SSRNode } from '#server/runtime'
import { hydrate } from '../../src/dom/index.ts'
import type { I18nConfig, SwapHooks } from '../../src/i18n/index.ts'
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
    detect: ['url', 'cookie', 'header'],
    switch: 'swap',
    ...more,
  }
  document.documentElement.lang = 'es'
  // A copy of its own for each.
  const copy = `../../src/i18n/index.ts?one-address-${copies++}`
  const i18n = (await import(copy)) as typeof import('../../src/i18n/index.ts')
  delete g.__FYRQO_I18N__
  return { i18n, hooks: g[SWAP] as SwapHooks }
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
afterEach(() => {
  globalThis.fetch = real
  choose('')
  delete g[NAV]
  history.replaceState(null, '', before)
})
afterAll(() => {
  delete g[SWAP]
  document.documentElement.lang = 'en'
})

/** The page that is swapped in when the host answered `address` with `sent`: its language, and the files asked for. */
async function swapped(hooks: SwapHooks, sent: string, address: string): Promise<string[]> {
  const next = new DOMParser().parseFromString(sent, 'text/html')
  asked = []
  await hooks.prepare(next, new URL(address, 'https://acme.dev'))
  expect(next.body.textContent).toBe(next.documentElement.lang)
  return [next.documentElement.lang, ...asked]
}

describe('a page that comes in another language than the reader’s', () => {
  test('is replaced by its file in theirs', async () => {
    const { hooks } = await load('none')
    choose('de')
    expect(await swapped(hooks, html('en', '/about'), '/about')).toEqual(['de', '/about.de.html'])
    expect(await swapped(hooks, html('en', '/'), '/')).toEqual(['de', '/index.de.html'])
    // `trailingSlash: 'always'`.
    expect(await swapped(hooks, html('en', '/about/'), '/about/')).toEqual(['de', '/about.de.html'])
    // The source's is the page itself: this one was fetched ahead, before the switch.
    choose('en')
    expect(await swapped(hooks, html('es', '/about'), '/about')).toEqual(['en', '/about'])
  })

  test('theirs is what the address names, then the saved one, then the one on screen', async () => {
    const query = await load('query')
    choose('de')
    expect(await swapped(query.hooks, html('en', '/about'), '/about?lang=es')).toEqual([
      'es',
      '/about.es.html',
    ])
    expect(await swapped(query.hooks, html('en', '/about'), '/about?lang=xx')).toEqual([
      'de',
      '/about.de.html',
    ])
    choose('')
    expect(await swapped(query.hooks, html('en', '/about'), '/about')).toEqual([
      'es',
      '/about.es.html',
    ])
    // The browser's languages come before the saved one here, and gave the page on screen.
    const header = await load('none', { detect: ['url', 'header', 'cookie'] })
    choose('de')
    expect(await swapped(header.hooks, html('en', '/about'), '/about')).toEqual([
      'es',
      '/about.es.html',
    ])
  })

  test('stays when nothing better is there', async () => {
    const { hooks } = await load('none', { pages: [{ path: '/legal', locales: ['en', 'de'] }] })
    choose('es')
    // In their language, rendered for them by a server, or not published in it.
    expect(await swapped(hooks, html('es', '/about'), '/about')).toEqual(['es'])
    expect(await swapped(hooks, html('en'), '/about')).toEqual(['en'])
    expect(await swapped(hooks, html('en', '/legal'), '/legal')).toEqual(['en'])
    // Without the file, and with one that is not what its name says.
    delete files['/about.es.html']
    expect(await swapped(hooks, html('en', '/about'), '/about')).toEqual(['en', '/about.es.html'])
    files['/about.es.html'] = html('en', '/about')
    expect(await swapped(hooks, html('en', '/about'), '/about')).toEqual(['en', '/about.es.html'])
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
