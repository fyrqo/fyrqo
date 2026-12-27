import { afterAll, describe, expect, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { compile } from '#compiler'
import * as i18n from '#i18n'
import * as resolve from '#i18n/resolve'
import type { LayoutModule, PageModule, RouteDef } from '#router'
import type { I18nLocale, I18nOptions, I18nRouting, PreferencesOptions } from '#spec'
import type { App, AppOptions, Handle } from '../../src/server/index.ts'
import {
  type CacheEntry,
  type CacheStore,
  createHandler,
  redirect,
  revalidatePath,
} from '../../src/server/index.ts'
import { SSRNode } from '../../src/server/runtime.ts'

let seq = 0
const out = join(import.meta.dir, '.compiled-i18n')
afterAll(() => rmSync(out, { recursive: true, force: true }))

async function load<T>(source: string, id = 'src/routes/+page.tsx'): Promise<T> {
  const { code } = compile(source, 'test.tsx', {
    mode: 'ssr',
    id,
    domRuntime: '#dom',
    ssrRuntime: '#server/runtime',
  })
  const file = join(out, `m${seq++}.ts`)
  await Bun.write(file, code)
  return import(file) as Promise<T>
}

const locale = (
  code: string,
  dir: 'ltr' | 'rtl',
  og: string,
  plural = 'n == 1 ? 0 : 1',
): I18nLocale => ({
  code,
  name: code,
  dir,
  og,
  plural: { categories: plural === '0' ? ['other'] : ['one', 'other'], expr: plural },
})

/** The test app's options; an `undefined` in `extra` removes that option. */
const options = (
  routing: I18nRouting,
  extra: { [K in keyof I18nOptions]?: I18nOptions[K] | undefined } = {},
): I18nOptions =>
  Object.fromEntries(
    Object.entries({ ...base(routing), ...extra }).filter(([, v]) => v !== undefined),
  ) as unknown as I18nOptions

const base = (routing: I18nRouting): I18nOptions => ({
  source: 'en',
  locales: [
    locale('en', 'ltr', 'en_US'),
    locale('es', 'ltr', 'es_ES'),
    locale('ar', 'rtl', 'ar_EG'),
  ],
  routing,
  domains: {},
  queryParam: 'lang',
  detect: ['url', 'cookie', 'header'],
  cookie: { name: 'fyrqo-locale', maxAge: 60 },
  site: 'https://acme.dev',
  // Message 0: the heading; 1: the head title; 2: the link's text.
  catalogs: {
    en: [null, null, null],
    es: ['¡Hola, <0>mundo</0>!', 'Inicio', 'Acerca'],
    ar: [null, null, null],
  },
  head: { Home: 1 },
})

const manifest = { islands: {}, loader: 'LOADER()' }
const page = await load<PageModule>(`
  import { l, m } from 'fyrqo/i18n'
  export const head = { title: 'Home' }
  export default function Page() {
    return <main><h1>{m(0, "Hello, <0>world</0>!", undefined, [(c) => <b>{c}</b>])}</h1><a href={l('/about')}>{m(2, "About")}</a></main>
  }`)
const about = await load<PageModule>(`export default function About() { return <p>about</p> }`)
const go = await load<PageModule>(
  `import { redirect } from 'fyrqo/server'
   export function loader() { throw redirect('/about') }
   export default function Go() { return <p /> }`,
)
const api: RouteDef['endpoint'] = {
  GET: (ctx) => Response.json({ locale: ctx.locale, path: ctx.url.pathname }),
}
const routes: RouteDef[] = [
  { id: '/', pattern: '/', page, layouts: [] },
  { id: '/about', pattern: '/about', page: about, layouts: [] },
  { id: '/go', pattern: '/go', page: go, layouts: [] },
  { id: '/api/where', pattern: '/api/where', endpoint: api, layouts: [] },
]

const handler = (o: I18nOptions | undefined, extra: Partial<App> = {}) =>
  createHandler({ routes, manifest, options: o ? { i18n: o } : {}, i18n: resolve, ...extra })
const get = (url: string, headers: Record<string, string> = {}): Request =>
  new Request(url.startsWith('http') ? url : `http://localhost${url}`, {
    headers: { accept: 'text/html', 'accept-language': 'en', ...headers },
  })

describe('without i18n', () => {
  test('the document is what it was: no locale code, attributes or tags', async () => {
    const plain = await (await createHandler({ routes, manifest })(get('/'))).text()
    // The resolve module passed in changes nothing without `i18n` options.
    const withRuntime = await (await handler(undefined)(get('/'))).text()
    expect(withRuntime).toBe(plain)
    expect(plain).toStartWith('<!doctype html><html lang="en"><head><meta charset="utf-8">')
    expect(plain).toContain('<h1>Hello, <b>world</b>!</h1><a href="/about">About</a>')
    expect(plain).not.toContain('hreflang')
    expect(plain).not.toContain('dir=')
  })
})

describe('prefix-except-source', () => {
  const h = handler(options('prefix-except-source'))

  test('the source at its own URL, others under their prefix', async () => {
    const en = await (await h(get('/'))).text()
    expect(en).toContain('<html lang="en" dir="ltr">')
    expect(en).toContain('<h1>Hello, <b>world</b>!</h1><a href="/about">About</a>')
    const res = await h(get('/es'))
    const es = await res.text()
    expect(res.status).toBe(200)
    expect(es).toContain('<html lang="es" dir="ltr">')
    expect(es).toContain('<title>Inicio</title>')
    expect(es).toContain('<h1>¡Hola, <b>mundo</b>!</h1><a href="/es/about">Acerca</a>')
    // Untranslated: the source.
    expect(await (await h(get('/ar'))).text()).toContain('<html lang="ar" dir="rtl">')
  })

  test('SEO: alternates, x-default, canonical and og:locale', async () => {
    const es = await (await h(get('/es/about?q=1'))).text()
    expect(es).toContain(
      '<link rel="alternate" hreflang="en" href="https://acme.dev/about?q=1"><link rel="alternate" hreflang="es" href="https://acme.dev/es/about?q=1"><link rel="alternate" hreflang="ar" href="https://acme.dev/ar/about?q=1"><link rel="alternate" hreflang="x-default" href="https://acme.dev/about?q=1"><link rel="canonical" href="https://acme.dev/es/about?q=1"><meta property="og:locale" content="es_ES"><meta property="og:locale:alternate" content="en_US"><meta property="og:locale:alternate" content="ar_EG">',
    )
  })

  test("SEO with trailingSlash 'always': every link is an address that answers", async () => {
    const i18n = options('prefix-except-source')
    const always = createHandler({
      routes,
      manifest,
      options: { i18n, trailingSlash: 'always' },
      i18n: resolve,
    })
    const about = await (await always(get('/es/about/?q=1'))).text()
    expect(about).toContain(
      '<link rel="alternate" hreflang="en" href="https://acme.dev/about/?q=1"><link rel="alternate" hreflang="es" href="https://acme.dev/es/about/?q=1"><link rel="alternate" hreflang="ar" href="https://acme.dev/ar/about/?q=1"><link rel="alternate" hreflang="x-default" href="https://acme.dev/about/?q=1"><link rel="canonical" href="https://acme.dev/es/about/?q=1">',
    )
    expect(await (await always(get('/es/'))).text()).toContain(
      '<link rel="alternate" hreflang="x-default" href="https://acme.dev/"><link rel="canonical" href="https://acme.dev/es/">',
    )
  })

  test('404s preserve explicit robots metadata without canonical or language links', async () => {
    const notFound =
      await load<PageModule>(`export const head={meta:[{name:'robots',content:'noindex'}]}
      export default function Missing(){return <h1>Unavailable</h1>}`)
    const response = await handler(options('prefix-except-source'), { notFound })(
      get('/__fyrqo_404__'),
    )
    expect(response.status).toBe(404)
    const html = await response.text()
    expect(html).toContain('noindex')
    expect(html).not.toMatch(/__fyrqo_404__|hreflang|canonical|og:locale/)
  })

  test('Open Graph alternates are unique even when languages map to the same region', async () => {
    const o = base('prefix-except-source')
    o.locales.push(locale('ar-EG', 'rtl', 'ar_EG'))
    const app = handler(o)
    const html = await (await app(get('/es/about'))).text()
    expect(html.match(/property="og:locale:alternate" content="ar_EG"/g)).toHaveLength(1)
    expect(html).toContain('hreflang="ar-EG"')
    expect(await (await app(get('/ar/about'))).text()).not.toContain(
      'og:locale:alternate" content="ar_EG',
    )
  })

  test('detection sends / to the reader’s locale, never crawlers', async () => {
    const res = await h(get('/', { 'accept-language': 'es-AR,es;q=0.9' }))
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('/es')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('vary')).toBe('Cookie, Accept-Language')
    const cookie = await h(get('/', { cookie: 'fyrqo-locale=ar', 'accept-language': 'es' }))
    expect(cookie.headers.get('location')).toBe('/ar')
    const bot = await h(get('/', { 'accept-language': 'es', 'user-agent': 'Googlebot/2.1' }))
    expect(bot.status).toBe(200)
    expect(bot.headers.get('vary')).toBe('Cookie, Accept-Language')
  })

  test('the home page in the source language is one link away, whatever the browser prefers', async () => {
    // As the guide writes the languages of a page without JavaScript: <a href="/" hreflang="en">.
    const picker = await load<PageModule>(`
      import { l } from 'fyrqo/i18n'
      export default function Picker() { return <a href={l('/', 'en')}>English</a> }`)
    const h = handler(options('prefix-except-source'), {
      routes: [...routes, { id: '/picker', pattern: '/picker', page: picker, layouts: [] }],
    })
    for (const reader of [{ 'accept-language': 'es-ES' }, { cookie: 'fyrqo-locale=es' }]) {
      const html = await (await h(get('/es/picker', reader))).text()
      const link = html.match(/<a href="([^"]+)">English/)?.[1] ?? ''
      const home = await h(get(link, reader))
      expect([link, home.status, home.headers.get('vary')]).toEqual(['/en', 200, null])
      const page = await home.text()
      expect(page).toContain('<html lang="en" dir="ltr">')
      expect(page).toContain('<link rel="canonical" href="https://acme.dev/">')
    }
  })

  test('the source’s prefix, unknown locales and redirects', async () => {
    const en = await h(get('/en/about?x=1'))
    expect([en.status, en.headers.get('location')]).toEqual([308, '/about?x=1'])
    expect((await h(get('/es-xx/about'))).status).toBe(404)
    expect((await h(get('/fr'))).status).toBe(404)
    // A loader's redirect stays in the request's locale.
    const r = await h(get('/es/go'))
    expect([r.status, r.headers.get('location')]).toEqual([303, '/es/about'])
  })

  test('a redirect of `handle` stays in the request’s locale, thrown or returned, as a loader’s does', async () => {
    const pathTranslations = {
      es: { '/login': '/entrar', '/about': '/datos', '/datos': '/cifras' },
    }
    const domains = { 'a.dev': 'en', 'a.es': 'es' }
    const to = async (routing: I18nRouting, path: string, handle: Handle) => {
      const o = options(routing, { pathTranslations, domains })
      const res = await handler(o, { hooks: { handle } })(get(path, { cookie: 'fyrqo-locale=es' }))
      return res.headers.get('location')
    }
    const thrown: Handle = () => {
      throw redirect('/login?next=1')
    }
    const returned: Handle = () => redirect('/login?next=1')
    for (const handle of [thrown, returned]) {
      expect(await to('prefix-except-source', '/es/about', handle)).toBe('/es/entrar?next=1')
      expect(await to('prefix-except-source', '/about', handle)).toBe('/login?next=1')
      expect(await to('prefix', '/es/about', handle)).toBe('/es/entrar?next=1')
      expect(await to('query', '/about?lang=es', handle)).toBe('/login?next=1&lang=es')
      expect(await to('domain', 'http://a.es/about', handle)).toBe('/entrar?next=1')
    }
    const written: Handle = () =>
      new Response(null, { status: 303, headers: { location: '/café' } })
    expect(await to('prefix-except-source', '/es/about', written)).toBe('/es/caf%C3%A9')
    // One that names its language, or the whole address, is left as it is.
    const named =
      (location: string): Handle =>
      () =>
        redirect(location)
    for (const location of ['/en/login', 'https://id.example/login'])
      expect(await to('prefix-except-source', '/es/about', named(location))).toBe(location)
    // What a route sent is there already, also when the hook makes a new answer of it.
    const again: Handle = async ({ ctx, resolve }) => {
      const res = await resolve(ctx)
      return new Response(null, { status: res.status, headers: res.headers })
    }
    expect(await to('domain', 'http://a.es/go', again)).toBe('/datos')
    expect(await to('prefix-except-source', '/es/go', again)).toBe('/es/datos')
  })

  test('a hook that knows its page by one address only sends nobody around for ever', async () => {
    const visit = async (handle: Handle, path: string, method = 'GET') => {
      const h = handler(
        options('prefix-except-source', { pathTranslations: { es: { '/about': '/qu%C3%A9-es' } } }),
        { hooks: { handle } },
      )
      const hops: string[] = []
      for (let to: string | null = path, how = method; to && hops.length < 9; how = 'GET') {
        const url: string = new URL(to, 'http://localhost').href
        const res = await h(new Request(url, { method: how, headers: { accept: 'text/html' } }))
        to = res.headers.get('location')
        hops.push(to ?? `${res.status}`)
      }
      return hops
    }
    const wall: Handle = ({ ctx, resolve }) => {
      if (ctx.url.pathname !== '/about') throw redirect(`/about?next=${ctx.url.pathname}`)
      return resolve(ctx)
    }
    const [there, back] = ['/es/qu%C3%A9-es', '/about']
    expect(await visit(wall, '/es/go')).toEqual([
      `${there}?next=/es/go`,
      `${back}?next=${there}`,
      '200',
    ])
    // What is sent to a page is answered with that page: only the visit after it is turned away.
    expect((await visit(wall, there, 'POST'))[0]).toBe(`${there}?next=${there}`)
    // By its route the page is known at each of its addresses.
    const byRoute: Handle = ({ ctx, resolve }) => {
      if (ctx.route.id !== '/about') throw redirect('/about')
      return resolve(ctx)
    }
    expect(await visit(byRoute, '/es/go')).toEqual([there, '200'])
  })

  test('ctx.locale in endpoints; the prefix is stripped before matching', async () => {
    const api = (path: string) => h(new Request(`http://localhost${path}`)).then((r) => r.json())
    expect(await api('/api/where')).toEqual({ locale: 'en', path: '/api/where' })
    expect(await api('/es/api/where')).toEqual({ locale: 'es', path: '/es/api/where' })
  })

  test('hooks see ctx.locale before routing', async () => {
    const hooked = handler(options('prefix-except-source'), {
      hooks: {
        handle: async ({ ctx, resolve }) => {
          const res = await resolve(ctx)
          res.headers.set('x-locale', ctx.locale)
          return res
        },
      },
    })
    expect((await hooked(get('/ar/about'))).headers.get('x-locale')).toBe('ar')
  })
})

describe('other routing modes', () => {
  test('prefix: every locale has one; unprefixed pages redirect', async () => {
    const h = handler(options('prefix'))
    const res = await h(get('/about', { 'accept-language': 'es' }))
    expect([res.status, res.headers.get('location')]).toEqual([302, '/es/about'])
    expect((await h(get('/about'))).headers.get('location')).toBe('/en/about')
    expect(await (await h(get('/en'))).text()).toContain('<a href="/en/about">About</a>')
  })

  test('domain: the host names the locale', async () => {
    const h = handler(
      options('domain', { domains: { 'acme.dev': 'en', 'acme.es': 'es' }, site: undefined }),
    )
    const es = await (await h(get('http://acme.es/'))).text()
    expect(es).toContain('<html lang="es" dir="ltr">')
    expect(es).toContain('<link rel="alternate" hreflang="en" href="http://acme.dev/">')
    expect(es).toContain('<link rel="canonical" href="http://acme.es/">')
  })

  test('query: the parameter names the locale; links keep it', async () => {
    const h = handler(options('query'))
    const es = await (await h(get('/?lang=es'))).text()
    expect(es).toContain('<a href="/about?lang=es">Acerca</a>')
    expect(es).toContain('<link rel="alternate" hreflang="en" href="https://acme.dev/?lang=en">')
    const detected = await h(get('/', { 'accept-language': 'es' }))
    expect(await detected.text()).toContain('<html lang="es"')
    expect(detected.headers.get('vary')).toBe('Cookie, Accept-Language')
  })

  test('none: cookie and header only', async () => {
    const h = handler(options('none'))
    const res = await h(get('/about', { cookie: 'fyrqo-locale=es' }))
    expect(res.status).toBe(200)
    expect(await res.text()).toContain('<html lang="es"')
    expect(res.headers.get('vary')).toBe('Cookie')
  })
})

describe('a request that sends something', () => {
  const sent: string[] = []
  const contact: PageModule = {
    action: async (ctx) => {
      const name = (await ctx.request.formData()).get('name')
      sent.push(`${ctx.locale} ${name}`)
      if (name === 'Bea') throw redirect('/about')
      return 'thanks'
    },
    default: (p) => new SSRNode(`<p>${p.form ?? 'form'}</p>`) as never,
  }
  const run = (routing: I18nRouting, extra: Partial<I18nOptions> = {}) => {
    const h = handler(options(routing, extra), {
      routes: [
        { id: '/', pattern: '/', page: contact, layouts: [] },
        { id: '/contact', pattern: '/contact', page: contact, layouts: [] },
      ],
    })
    return async (
      path: string,
      headers: Record<string, string>,
      name = 'Ada',
      platform?: unknown,
    ) => {
      sent.length = 0
      const { url, headers: asked } = get(path, headers)
      const body = new URLSearchParams({ name })
      const res = await h(new Request(url, { method: 'POST', headers: asked, body }), platform)
      const page = await res.text()
      return {
        status: res.status,
        location: res.headers.get('location'),
        lang: page.match(/<html lang="(\w+)"/)?.[1],
        thanked: page.includes('<p>thanks</p>'),
        sent: [...sent],
      }
    }
  }
  const answered = (lang: string) => ({
    status: 200,
    location: null,
    lang,
    thanked: true,
    sent: [`${lang} Ada`],
  })
  const spanish = { 'accept-language': 'es-ES,es;q=0.9' }

  test('is answered where it was sent, in the language of that address', async () => {
    const post = run('prefix-except-source', { neutralPaths: ['/', '/contact'] })
    for (const path of ['/', '/contact', '/en', '/en/contact'])
      for (const reader of [spanish, { cookie: 'fyrqo-locale=es' }])
        expect([path, await post(path, reader)]).toEqual([path, answered('en')])
    expect(await post('/es/contact', { 'accept-language': 'en' })).toEqual(answered('es'))
    // The same address asked for by the same reader is still negotiated.
    const h = handler(options('prefix-except-source'))
    expect((await h(get('/', spanish))).headers.get('location')).toBe('/es')
  })

  test('a redirect of its action stays in that language', async () => {
    const post = run('prefix-except-source')
    expect(await post('/', spanish, 'Bea')).toMatchObject({ status: 303, location: '/about' })
    expect(await post('/es', {}, 'Bea')).toMatchObject({ status: 303, location: '/es/about' })
  })

  test('an address that names no language is answered in the reader’s', async () => {
    expect(await run('prefix')('/contact', spanish)).toEqual(answered('es'))
    expect(await run('query')('/contact', spanish)).toEqual(answered('es'))
    expect(await run('none')('/contact', spanish)).toEqual(answered('es'))
  })

  test('a trusted country does not move it either', async () => {
    const post = run('prefix-except-source', {
      detect: ['url', 'cookie', 'country'],
      countries: { ES: 'es' },
      persistCountry: true,
    })
    expect(await post('/', {}, 'Ada', { country: 'ES' })).toEqual(answered('en'))
  })
})

describe('prerendering', () => {
  test('a static locale script for query routing, and root-relative alternates without site', async () => {
    const h = handler(options('query', { site: undefined, script: 'OPEN_LOCALE()' }))
    const html = await (await h(get('/', { 'x-fyrqo-prerender': '1' }))).text()
    expect(html).toContain('initial-scale=1"><script>OPEN_LOCALE()</script><title>Home</title>')
    expect(html).toContain('<link rel="alternate" hreflang="es" href="/?lang=es">')
  })

  test('a page whose languages share its address names it for that script', async () => {
    const missing = await load<PageModule>(
      'export default function Missing() { return <p>missing</p> }',
    )
    const html = async (path: string, more: AppOptions = {}): Promise<string> => {
      const i18n = options('none', { script: 'OPEN_LOCALE()' })
      const h = handler(i18n, { notFound: missing, options: { i18n, preferences, ...more } })
      return (await h(get(path, { 'x-fyrqo-prerender': '1' }))).text()
    }
    const about = await html('/about?x=1')
    expect(about).toContain('<html lang="en" dir="ltr" data-fyrqo-page="/about" data-text-size="')
    expect(about).toContain('<script>SET_PREFS()</script><script>OPEN_LOCALE()</script>')
    // The address as the app writes it.
    expect(await html('/about/', { trailingSlash: 'always' })).toContain(
      ' data-fyrqo-page="/about/"',
    )
    // An address without a page has no files to choose from.
    const none = await html('/nope')
    expect(none).toContain('<p>missing</p>')
    expect(none).toContain('SET_PREFS()')
    expect(none).not.toMatch(/OPEN_LOCALE|data-fyrqo-page/)
  })
})

const preferences: PreferencesOptions = {
  cookie: 'fyrqo-prefs',
  maxAge: 60,
  declared: [
    {
      name: 'textSize',
      values: ['normal', 'large'],
      default: 'normal',
      attribute: 'data-text-size',
    },
    { name: 'density', values: ['comfy', 'compact'], default: 'comfy', attribute: 'data-density' },
  ],
  script: 'SET_PREFS()',
}
const sized = await load<LayoutModule>(`
  import { preference } from 'fyrqo/store'
  const size = preference('textSize', { values: ['normal', 'large'], default: 'normal' })
  export default function L(props: { children: unknown }) {
    return <div data-size={size.value}>{props.children}</div>
  }`)

describe('preferences', () => {
  const h = createHandler({
    routes: [{ id: '/about', pattern: '/about', page: about, layouts: [sized] }],
    manifest,
    options: { preferences },
  })

  test('the server renders the reader’s values into <html> and components', async () => {
    const html = await (
      await h(get('/about', { cookie: 'a=1; fyrqo-prefs=textSize%3Dlarge%26density%3Dhuge' }))
    ).text()
    // A value that is not declared is the default.
    expect(html).toContain('<html lang="en" data-text-size="large" data-density="comfy">')
    expect(html).toContain('<div data-size="large"><p>about</p></div>')
    expect(html).not.toContain('SET_PREFS')
  })

  test('defaults without the cookie; prerendered pages set them before paint', async () => {
    const html = await (await h(get('/about', { 'x-fyrqo-prerender': '1' }))).text()
    expect(html).toContain('<html lang="en" data-text-size="normal" data-density="comfy">')
    expect(html).toContain('initial-scale=1"><script>SET_PREFS()</script><title>')
  })
})

test('revalidatePath drops the cached copy of a translated page in every locale', async () => {
  let renders = 0
  const counted: PageModule = {
    revalidate: 3600,
    loader: () => ++renders,
    default: (p) => new SSRNode(`<p>render ${p.data as number}</p>`) as never,
  }
  for (const routing of ['prefix-except-source', 'query'] as const) {
    const h = createHandler({
      routes: [{ id: '/blog', pattern: '/blog', layouts: [], page: counted }],
      manifest,
      options: { i18n: options(routing) },
      i18n: resolve,
    })
    const es = routing === 'query' ? '/blog?lang=es' : '/es/blog'
    const render = async (path: string) =>
      (await (await h(get(path))).text()).match(/render (\d+)/)?.[1]
    const first = [await render('/blog'), await render(es)]
    expect([await render('/blog'), await render(es)]).toEqual(first) // both cached
    await revalidatePath('/blog')
    const fresh = [await render('/blog'), await render(es)]
    expect(fresh[0]).not.toBe(first[0])
    expect(fresh[1]).not.toBe(first[1])
  }
})

test('revalidatePath drops a page at the addresses its languages give it', async () => {
  const pathTranslations = { es: { '/news/[id]': '/noticias/[id]', '/news': '/noticias' } }
  const domains = { 'a.dev': 'en', 'a.es': 'es' }
  const cases: [I18nRouting, string[]][] = [
    ['prefix-except-source', ['/news', '/es/noticias', '/es/news', '/es/noticias?page=2']],
    ['domain', ['http://a.dev/news', 'http://a.es/noticias', 'http://a.es/noticias?page=2']],
  ]
  // The built-in store, which lists its keys, and one of an app's own that does not.
  for (const keys of [true, false])
    for (const [routing, addresses] of cases) {
      let renders = 0
      const counted: PageModule = {
        revalidate: 3600,
        loader: () => ++renders,
        default: (p) => new SSRNode(`<p>render ${p.data as number}</p>`) as never,
      }
      const kept = new Map<string, CacheEntry>()
      const store: CacheStore = {
        get: (key) => kept.get(key),
        set: (key, entry) => void kept.set(key, entry),
        delete: (key) => void kept.delete(key),
      }
      const h = createHandler({
        routes: [
          { id: '/news', pattern: '/news', layouts: [], page: counted },
          { id: '/news/[id]', pattern: '/news/[id]', layouts: [], page: counted },
        ],
        manifest,
        options: {
          i18n: options(routing, { pathTranslations, domains }),
          ...(keys ? {} : { cache: { store } }),
        },
        i18n: resolve,
      })
      const state = async (path: string) => {
        const res = await h(get(path))
        await res.text()
        return res.headers.get('x-fyrqo-cache')
      }
      const story = routing === 'domain' ? 'http://a.es/noticias/41' : '/es/noticias/41'
      const all = [...addresses, story]
      for (const path of all) await state(path)
      for (const path of all) expect([path, await state(path)]).toEqual([path, 'HIT'])
      await revalidatePath('/news')
      // A store that does not list its keys keeps the copies with a query until they are stale.
      for (const path of addresses.filter((a) => keys || !a.includes('?')))
        expect([keys, path, await state(path)]).toEqual([keys, path, 'MISS'])
      expect(await state(story)).toBe('HIT')
      await revalidatePath('/news/41')
      expect(await state(story)).toBe('MISS')
    }
})

test('a translated page rendered before revalidatePath is not cached after it, in any locale', async () => {
  for (const routing of ['prefix-except-source', 'query'] as const) {
    let edition = 1
    const paused: (() => void)[] = []
    const catalog: PageModule = {
      revalidate: 300,
      loader: async () => {
        const read = edition
        await new Promise<void>((resume) => paused.push(resume))
        return read
      },
      default: (p) => new SSRNode(`<p>edition ${p.data as number}</p>`) as never,
    }
    const h = createHandler({
      routes: [{ id: '/catalog', pattern: '/catalog', layouts: [], page: catalog }],
      manifest,
      options: { i18n: options(routing) },
      i18n: resolve,
    })
    const es = routing === 'query' ? '/catalog?lang=es' : '/es/catalog'
    // In an object: an async function that returned the response itself would wait for it.
    const ask = async (path: string): Promise<{ response: Promise<Response> }> => {
      const response = h(get(path))
      await Bun.sleep(5)
      return { response }
    }
    const state = async (res: Response) => [
      res.headers.get('x-fyrqo-cache'),
      (await res.text()).match(/edition \d+/)?.[0],
    ]
    // Both locales' renders have read edition 1 when the publisher invalidates the page by its own path.
    const early = [await ask('/catalog'), await ask(es)]
    expect(paused.length).toBe(2)
    edition = 2
    await revalidatePath('/catalog')
    for (const resume of paused.splice(0)) resume()
    for (const { response } of early)
      expect(await state(await response)).toEqual(['MISS', 'edition 1'])
    for (const path of ['/catalog', es]) {
      const next = await ask(path)
      for (const resume of paused.splice(0)) resume()
      expect([path, ...(await state(await next.response))]).toEqual([path, 'MISS', 'edition 2'])
      const again = await ask(path)
      expect([path, ...(await state(await again.response))]).toEqual([path, 'HIT', 'edition 2'])
    }
  }
})

describe('opt-in neutral pages and country preferences', () => {
  const o = options('prefix-except-source', {
    neutralPaths: ['/', '/about'],
    persistCountry: true,
    detect: ['url', 'cookie', 'country'],
    countries: { ES: 'es', US: 'en' },
  })
  const run = handler(o)
  const visit = (path: string, country: string, headers: Record<string, string> = {}) =>
    run(get('https://site.test' + path, headers), { country })

  test('only a successful first country match writes, including the source', async () => {
    const first = await visit('/about?ref=demo', 'ES')
    expect(first.status).toBe(302)
    expect(first.headers.get('location')).toBe('/es/about?ref=demo')
    expect(first.headers.getSetCookie()).toEqual([
      'fyrqo-locale=es; Path=/; Max-Age=60; SameSite=Lax; Secure',
    ])
    expect(first.headers.get('cache-control')).toBe('private, no-store')
    const again = await visit('/', 'US', { cookie: 'fyrqo-locale=es' })
    expect(again.headers.get('location')).toBe('/es')
    expect(again.headers.has('set-cookie')).toBe(false)
    const source = await visit('/about', 'US', { cookie: 'fyrqo-locale=invalid' })
    expect(source.status).toBe(200)
    expect(source.headers.get('set-cookie')).toContain('fyrqo-locale=en;')
    expect(source.headers.get('vary')).toBe('*')
    expect(source.headers.get('cache-control')).toBe('private, no-store')
    const saved = await visit('/about', 'ES', { cookie: 'fyrqo-locale=en' })
    expect(saved.status).toBe(200)
    expect(saved.headers.has('set-cookie')).toBe(false)
    expect(saved.headers.get('cache-control')).toBe('private, no-store')
  })

  test('preserves explicit URLs, does not write on non-visits or over saved choices', async () => {
    const off = handler({ ...o, cookie: false })
    const denied = await run(get('/about'), { cf: { country: 'ES' }, allowLocaleCookie: false })
    expect(denied.status).toBe(302)
    const countryFirst = handler({ ...o, detect: ['country', 'cookie'] })
    for (const response of [
      denied,
      await off(get('/'), { country: 'ES' }),
      await visit('/es/about', 'US'),
      await visit('/api/where', 'ES'),
      await visit('/missing', 'US'),
      await visit('/', 'XX'),
      await run(get('/', { 'cf-ipcountry': 'ES' })),
      await run(new Request('https://site.test/', { method: 'HEAD' }), { country: 'ES' }),
      await visit('/about', 'ES', { purpose: 'prefetch' }),
      await visit('/about', 'ES', { 'sec-purpose': 'prefetch;prerender' }),
      await visit('/about', 'ES', { 'sec-fetch-dest': 'empty' }),
      await visit('/about', 'ES', { accept: 'text/html;q=0, application/json' }),
      await visit('/about', 'ES', { 'user-agent': 'SearchBot' }),
      await countryFirst(get('/', { cookie: 'fyrqo-locale=ar' }), { country: 'ES' }),
    ])
      expect(response.headers.has('set-cookie')).toBe(false)
  })

  test('the edge host can veto writes and keeps status, body and existing headers intact', async () => {
    const handle = resolve.localeHandler({ ...o, routes: ['/', '/about'] })
    const next = () =>
      new Response('ok', { headers: { 'content-type': 'text/html', 'set-cookie': 'other=1' } })
    const result = await handle(get('/about'), next, { country: 'US' })
    expect(await result.text()).toBe('ok')
    expect(result.headers.getSetCookie()).toEqual([
      'other=1',
      'fyrqo-locale=en; Path=/; Max-Age=60; SameSite=Lax',
    ])
    const declined = await handle(get('/about'), next, { country: 'US', allowLocaleCookie: false })
    expect(declined.headers.getSetCookie()).toEqual(['other=1'])
    for (const response of [
      new Response('failed', { status: 500 }),
      Response.json({}),
      new Response(null),
      new Response(null, { status: 304 }),
    ]) {
      const actual = await handle(get('/'), () => response, { country: 'US' })
      expect(actual.status).toBe(response.status)
      expect(actual.headers.has('set-cookie')).toBe(false)
    }
    const manual = await handle(
      get('/'),
      () =>
        new Response(null, {
          headers: { 'content-type': 'text/html', 'set-cookie': 'fyrqo-locale=ar' },
        }),
      { country: 'US' },
    )
    expect(manual.headers.getSetCookie()).toEqual(['fyrqo-locale=ar'])
    for (const accept of ['application/json', 'text/html;q=0, */*', 'application/json,*/*;q=0.5']) {
      const nonPage = await handle(get('/about', { accept }), next, { country: 'ES' })
      expect(nonPage.status).toBe(200)
      expect(nonPage.headers.getSetCookie()).toEqual(['other=1'])
    }
    expect((await handle(get('/api/where'), next, { country: 'ES' })).status).toBe(200)
  })
})

test('localized and encoded paths share route rules, header rules and rate counters', async () => {
  const h = handler(undefined, {
    options: {
      i18n: options('prefix-except-source'),
      rateLimit: { '/about': { limit: 1, window: 60, key: 'global' } },
      headers: [{ path: '/about', set: { 'x-level': 'common' } }],
    },
  })
  const first = await h(get('/es/ab%6fut'))
  expect(first.status).toBe(200)
  expect(first.headers.get('x-level')).toBe('common')
  expect((await h(get('/about'))).status).toBe(429)
})

describe('`locale()` is `ctx.locale`', () => {
  const both = (ctx: { locale: string }) => [i18n.locale(), ctx.locale].join('=')
  /** A page that says it in its head, loader and body, each after others had time to run. */
  const said: PageModule = {
    head: (ctx: { locale: string; data: unknown }) => ({ title: `${both(ctx)} ${ctx.data}` }),
    loader: async (ctx) => {
      await Bun.sleep(ctx.locale === 'es' ? 4 : 1)
      return both(ctx)
    },
    default: () => new SSRNode(`<i>${i18n.locale()}</i>`) as never,
  }
  const seen = (rule: Partial<PageModule> = {}): RouteDef[] => [
    {
      id: '/',
      pattern: '/',
      page: { ...said, ...rule },
      layouts: [{ head: (ctx) => ({ description: both(ctx) }), default: (p) => p.children }],
    },
    {
      id: '/api/where',
      pattern: '/api/where',
      endpoint: { GET: (ctx) => new Response(both(ctx)) },
      layouts: [],
    },
  ]
  const hooked: string[] = []
  const hooks: Partial<App> = {
    hooks: {
      handle: ({ ctx, resolve }) => {
        hooked.push(both(ctx))
        return resolve(ctx)
      },
    },
  }
  const shown = (html: string) => [
    html.match(/<title>(.*?)<\/title>/)?.[1],
    html.match(/name="description" content="(.*?)"/)?.[1],
    html.match(/<i>(.*?)<\/i>/)?.[1],
  ]
  const all = (code: string) => [`${code}=${code} ${code}=${code}`, `${code}=${code}`, code]

  test('in head, layouts, loaders, endpoints and hooks, however many languages are asked for at once', async () => {
    const h = handler(options('prefix'), { routes: seen(), ...hooks })
    const codes = Array.from({ length: 30 }, (_, i) => ['en', 'es', 'ar'][i % 3] as string)
    const pages = await Promise.all(codes.map(async (c) => (await h(get(`/${c}`))).text()))
    expect(pages.map(shown)).toEqual(codes.map(all))
    expect(await (await h(get('/api/where', { 'accept-language': 'es' }))).text()).toBe('es=es')
    expect(new Set(hooked)).toEqual(new Set(['en=en', 'es=es', 'ar=ar']))
  })

  test('in prerendered pages and in copies for everybody', async () => {
    const h = handler(options('prefix'), { routes: seen({ revalidate: 60 }) })
    for (const code of ['es', 'en', 'es']) {
      expect(shown(await (await h(get(`/${code}`))).text())).toEqual(all(code))
      const file = await h(get(`/${code}`, { 'x-fyrqo-prerender': '1' }))
      expect(shown(await file.text())).toEqual(all(code))
    }
  })

  test('without `i18n`: the language of the app, or the default', async () => {
    for (const [lang, code] of [
      [undefined, 'en'],
      ['de', 'de'],
    ] as const) {
      const h = createHandler({ routes: seen(), manifest, options: lang ? { lang } : {} })
      expect(shown(await (await h(get('/'))).text())).toEqual(all(code))
      expect(await (await h(get('/api/where'))).text()).toBe(`${code}=${code}`)
    }
    // Outside of a request, where nothing tells: still a language that `Intl` takes.
    expect(new Intl.NumberFormat(i18n.locale()).format(1.5)).toBe('1.5')
  })
})
