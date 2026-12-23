import '../dom/setup.ts'
import { afterAll, describe, expect, test } from 'bun:test'

// What the build defines in a translated app; read when the module loads.
const g = globalThis as Record<string | symbol, unknown>
g.__FYRQO_I18N__ = {
  source: 'en',
  locales: [
    { code: 'en', name: 'English', dir: 'ltr' },
    { code: 'es', name: 'Español', dir: 'ltr' },
  ],
  routing: 'prefix-except-source',
  pages: [{ path: '/guide/**', locales: ['en'] }],
  domains: {},
  queryParam: 'lang',
  detect: ['url', 'cookie'],
  cookie: { name: 'fyrqo-locale', maxAge: 60 },
  switch: 'swap',
  neutral: '^/?$',
}
document.documentElement.lang = 'es'
history.replaceState(null, '', '/es/page?x=1#top')
// A copy of its own: other tests load the module without the define.
const fresh = '../../src/i18n/index.ts?browser'
const i18n = (await import(fresh)) as typeof import('../../src/i18n/index.ts')
delete g.__FYRQO_I18N__

const SWAP = Symbol.for('fyrqo.swap')
const NAV = Symbol.for('fyrqo.navigation')
interface Hooks {
  prepare: (d: Document) => Promise<unknown> | undefined
  apply: (d: Document) => void
}
const hooks = g[SWAP] as Hooks
afterAll(() => {
  delete g[SWAP]
  delete g[NAV]
  document.documentElement.lang = 'en'
  history.replaceState(null, '', '/page?x=1')
})

const page = (lang: string, body = ''): Document =>
  new DOMParser().parseFromString(
    `<html lang="${lang}"><head><title>${lang}</title></head><body>${body}</body></html>`,
    'text/html',
  )

describe('in the browser', () => {
  test('the page’s locale, loaded catalogs and localized links', () => {
    expect(i18n.locale()).toBe('es')
    expect(i18n.locales.map((l) => l.code)).toEqual(['en', 'es'])
    expect(i18n.t(0, 'Hello')).toBe('Hello')
    ;(g as { __fyrqo_i18n?: unknown }).__fyrqo_i18n = { es: { 0: 'Hola', 1: ['# día', '# días'] } }
    expect(i18n.t(0, 'Hello')).toBe('Hola')
    expect(i18n.plural(2, { one: '# day', other: '# days' }, 1)).toBe('2 días')
    expect(i18n.l('/about')).toBe('/es/about')
    expect(i18n.l('/about', 'en')).toBe('/about')
  })

  test('the swap hooks: catalogs before, the locale in the same frame', async () => {
    expect(hooks.prepare(page('es'))).toBeUndefined()
    expect(await hooks.prepare(page('en'))).toEqual([])
    hooks.apply(page('fr'))
    expect(i18n.locale()).toBe('es')
    hooks.apply(page('en'))
    expect(i18n.locale()).toBe('en')
    expect(i18n.t(0, 'Hello')).toBe('Hello')
    hooks.apply(page('es'))
  })

  test('a language menu and links honor publication without changing the reader’s choice', async () => {
    expect(i18n.localesFor('/es/guide/setup/?q=1#intro').map((l) => l.code)).toEqual(['en'])
    expect(i18n.localesFor('/es/page')).toBe(i18n.locales)
    expect(i18n.l('/guide/setup?q=1#intro', 'es')).toBe('/guide/setup?q=1#intro')
    expect(i18n.l('/page#back', 'es')).toBe('/es/page#back')
    const saved = location.href
    history.replaceState(null, '', '/guide/setup')
    try {
      i18n.rememberLocale('en')
      await i18n.setLocale('es')
      expect(document.cookie).toContain('fyrqo-locale=en')
      expect(location.pathname).toBe('/guide/setup')
    } finally {
      history.replaceState(null, '', saved)
      i18n.clearLocale()
    }
  })

  test('setLocale: the cookie, then the page in the other locale through the router', async () => {
    expect(i18n.localeRoute('/es/page/?x=1#top')).toEqual({ id: '/page', path: '/page/?x=1#top' })
    expect(i18n.localeRoute('/es#news')).toEqual({ id: '/', path: '/#news' })
    await i18n.setLocale('es')
    expect(document.cookie).toContain('fyrqo-locale=es')
    i18n.clearLocale()
    expect(document.cookie).not.toContain('fyrqo-locale=')
    i18n.rememberLocale('es')
    i18n.rememberLocale('xx')
    expect(document.cookie).toContain('fyrqo-locale=es')
    await i18n.setLocale('fr')
    const calls: [string, object][] = []
    g[NAV] = { go: async (url: string, o: object) => void calls.push([url, o]) }
    await i18n.navigateLocale('en')
    expect(document.cookie).toContain('fyrqo-locale=es')
    i18n.rememberLocale('en')
    expect(calls).toEqual([['/page?x=1#top', { type: 'code', replace: false }]])
    expect(document.cookie).toContain('fyrqo-locale=en')
  })

  test('the home page in the source language has a prefix where only the address can say the language', async () => {
    const calls: string[] = []
    g[NAV] = { go: async (url: string) => void calls.push(url) }
    const saved = location.href
    history.replaceState(null, '', '/es?x=1')
    try {
      // As the server writes them, so an island that starts leaves its links alone.
      expect([i18n.l('/', 'en'), i18n.l('/')]).toEqual(['/en', '/es'])
      await i18n.navigateLocale('en')
      // The cookie says it: the address stays the one everybody shares.
      await i18n.setLocale('en')
      expect(calls).toEqual(['/en?x=1', '/?x=1'])
    } finally {
      history.replaceState(null, '', saved)
    }
  })

  test('the switch goes to the same page, also when its address ends like a file', async () => {
    const calls: string[] = []
    g[NAV] = { go: async (url: string) => void calls.push(url) }
    const saved = location.href
    hooks.apply(page('en'))
    try {
      for (const path of ['/notes/v1.2', '/blog/a.b?x=1']) {
        history.replaceState(null, '', path)
        await i18n.navigateLocale('es')
      }
      expect(calls).toEqual(['/es/notes/v1.2', '/es/blog/a.b?x=1'])
    } finally {
      hooks.apply(page('es'))
      history.replaceState(null, '', saved)
    }
  })

  test('without the router: fetches the page and swaps it in place', async () => {
    delete g[NAV]
    const real = globalThis.fetch
    const asked: string[] = []
    globalThis.fetch = (async (url: string) => {
      asked.push(url)
      return new Response(
        '<!doctype html><html lang="en" dir="ltr"><head><title>Page</title></head><body><p>Hello</p></body></html>',
        { headers: { 'content-type': 'text/html' } },
      )
    }) as typeof fetch
    // Nodes marked data-fyrqo-keep (the router's announcer) survive the swap. One is added here so the
    // test does not depend on whether an earlier test in the same process left the announcer behind.
    const kept = Object.assign(document.createElement('div'), { textContent: 'kept' })
    kept.setAttribute('data-fyrqo-keep', '')
    document.body.append(kept)
    try {
      await i18n.setLocale('en')
    } finally {
      globalThis.fetch = real
    }
    expect(asked).toEqual(['/page?x=1#top'])
    expect(document.documentElement.getAttribute('dir')).toBe('ltr')
    expect(kept.isConnected).toBe(true)
    const page = [...document.body.children].filter((el) => !el.hasAttribute('data-fyrqo-keep'))
    expect(page.map((el) => el.outerHTML)).toEqual(['<p>Hello</p>'])
    expect(location.pathname).toBe('/page')
    expect(location.hash).toBe('#top')
    expect(i18n.locale()).toBe('en')
  })
})
