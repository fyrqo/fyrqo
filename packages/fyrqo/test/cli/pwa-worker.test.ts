import { describe, expect, spyOn, test } from 'bun:test'
import {
  type LanguageRules,
  languageByCookie,
  serviceWorker,
  type WorkerOptions,
} from '../../src/cli/pwa-worker.ts'
import { withCookie } from '../../src/server/responses.ts'

/**
 * The generated worker, run against a Cache Storage that matches as the specification says
 * (https://w3c.github.io/ServiceWorker/#request-matches-cached-item): same URL, `GET`, and for every header the
 * stored response names in `Vary`, the same value in the stored request and the asking one.
 */
const ORIGIN = 'https://app.test'

interface MatchOptions {
  ignoreVary?: boolean
  cacheName?: string
}

class FakeCache {
  entries: { request: Request; response: Response }[] = []
  private matches(
    stored: { request: Request; response: Response },
    asked: Request,
    o?: MatchOptions,
  ) {
    if (stored.request.url !== asked.url) return false
    if (o?.ignoreVary) return true
    const vary = stored.response.headers.get('vary')
    if (!vary) return true
    return vary.split(',').every((field) => {
      const name = field.trim()
      return name !== '*' && stored.request.headers.get(name) === asked.headers.get(name)
    })
  }
  private request(input: Request | string): Request {
    return typeof input === 'string' ? new Request(new URL(input, ORIGIN)) : input
  }
  async match(input: Request | string, o?: MatchOptions): Promise<Response | undefined> {
    const asked = this.request(input)
    const stored = this.entries.find((e) => this.matches(e, asked, o))?.response
    // A stored response keeps how it was reached (`clone()` of a test double does not).
    return stored && like(stored.clone(), stored)
  }
  async put(input: Request | string, response: Response): Promise<void> {
    const request = this.request(input)
    if (response.status === 206 || response.headers.get('vary') === '*') throw new TypeError('put')
    this.entries = this.entries.filter((e) => !this.matches(e, request))
    this.entries.push({ request, response })
  }
  async delete(input: Request | string, o?: MatchOptions): Promise<boolean> {
    const asked = this.request(input)
    const before = this.entries.length
    this.entries = this.entries.filter((e) => !this.matches(e, asked, o))
    return this.entries.length < before
  }
  async keys(): Promise<Request[]> {
    return this.entries.map((e) => e.request)
  }
  async matchAll(): Promise<Response[]> {
    return this.entries.map((e) => e.response)
  }
}

class FakeCacheStorage {
  named = new Map<string, FakeCache>()
  async open(name: string): Promise<FakeCache> {
    let cache = this.named.get(name)
    if (!cache) {
      cache = new FakeCache()
      this.named.set(name, cache)
    }
    return cache
  }
  /** One cache by `cacheName`, or every cache of the origin, in the order they were made. */
  async match(input: Request | string, o?: MatchOptions): Promise<Response | undefined> {
    for (const [name, cache] of this.named) {
      if (o?.cacheName !== undefined && o.cacheName !== name) continue
      const hit = await cache.match(input, o)
      if (hit) return hit
    }
    return undefined
  }
  async has(name: string): Promise<boolean> {
    return this.named.has(name)
  }
  async keys(): Promise<string[]> {
    return [...this.named.keys()]
  }
  async delete(name: string): Promise<boolean> {
    return this.named.delete(name)
  }
}

/** `response` with what only a browser sets, as `from` has it. */
function like(response: Response, from: { type?: string; url?: string; redirected?: boolean }) {
  for (const name of ['type', 'url', 'redirected'] as const)
    if (from[name] !== undefined) Object.defineProperty(response, name, { value: from[name] })
  return response
}

/** A same-origin response, as a worker's `fetch()` gives it: a page, unless the headers say otherwise. */
const answer = (body: string, headers: Record<string, string> = {}, status = 200): Response =>
  like(new Response(body, { status, headers: { 'content-type': 'text/html', ...headers } }), {
    type: 'basic',
  })
/** What a visit gets of a redirect: the browser follows it by itself. */
const redirected = (): Response => like(new Response(null), { type: 'opaqueredirect' })
const PNG = { 'content-type': 'image/png' }

type Kind = 'navigate' | 'router' | 'image'
/** A request as the browser hands it to the worker: a navigation, or a subresource by its destination. */
function ask(path: string, kind: Kind = 'navigate', init: RequestInit = {}): Request {
  const accept = {
    navigate: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    router: 'text/html',
    image: 'image/avif,image/webp,*/*;q=0.8',
  }[kind]
  const headers = new Headers(init.headers)
  if (!headers.has('accept')) headers.set('accept', accept)
  const request = new Request(ORIGIN + path, { ...init, headers })
  Object.defineProperty(request, 'mode', { value: kind === 'navigate' ? 'navigate' : 'cors' })
  Object.defineProperty(request, 'destination', {
    value: kind === 'image' ? 'image' : kind === 'navigate' ? 'document' : '',
  })
  return request
}

/** What a server says; `anonymous`: the request came without the visitor's cookies. `undefined`: no network. */
type Server = (path: string, request: Request, anonymous: boolean) => Response | undefined

/** Loads the worker with its own Cache Storage and a network that a `Server` answers. */
function worker(options: Partial<WorkerOptions> = {}) {
  const sw = serviceWorker({ cache: 'fyrqo-2', precache: [], assetsPrefix: '/_fyrqo/', ...options })
  const caches = new FakeCacheStorage()
  const listeners: [type: string, f: (e: unknown) => void][] = []
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, f: (e: unknown) => void) => listeners.push([type, f]),
    skipWaiting: async () => {
      log.push('active')
    },
    clients: { claim: async () => {} },
  }
  const log: string[] = []
  let server: Server = () => undefined
  const fetch = async (input: Request | string, init?: RequestInit): Promise<Response> => {
    const request = typeof input === 'string' ? new Request(new URL(input, ORIGIN)) : input
    const { pathname, search } = new URL(request.url)
    const anonymous = init?.credentials === 'omit'
    log.push(`${anonymous ? 'anonymous ' : ''}${pathname}${search}`)
    const response = server(pathname + search, request, anonymous)
    if (!response) throw new TypeError('Failed to fetch')
    return like(response, { url: response.url || request.url })
  }
  new Function('self', 'caches', 'fetch', sw)(self, caches, fetch)
  /** Runs an event's listeners, and what they do behind the answer. */
  const run = async (type: string, event: object = {}): Promise<Response | undefined> => {
    let response: Promise<Response> | undefined
    const behind: Promise<unknown>[] = []
    for (const [name, f] of listeners)
      if (name === type)
        f({
          ...event,
          respondWith: (r: Promise<Response>) => (response = r),
          waitUntil: (p: Promise<unknown>) => behind.push(p),
        })
    // A rejected answer is a network error for the page.
    const settled = await response?.catch(() => undefined)
    for (let i = 0; i < behind.length; i++) await behind[i]
    return settled
  }
  return {
    caches,
    /** The network's requests, and `active` where the worker takes over. */
    log,
    serve(next: Server) {
      server = next
    },
    offline() {
      server = () => undefined
    },
    /** What the page gets for `request`; `undefined` when the worker leaves it to the browser. */
    fetch: (request: Request) => run('fetch', { request }),
    install: () => run('install'),
    activate: () => run('activate'),
    /** The addresses in one of the worker's caches, oldest first: `''` is what the install stored. */
    paths: (cache: '' | 'pages' | 'files' | 'personal' = 'pages'): string[] =>
      (caches.named.get(`fyrqo-2${cache && `.${cache}`}`)?.entries ?? []).map(({ request }) => {
        const { pathname, search } = new URL(request.url)
        return pathname + search
      }),
  }
}

const text = async (response: Response | undefined): Promise<string> =>
  response && response.type !== 'error' ? response.text() : 'NO ANSWER'

describe('offline reads come from the app’s own caches', () => {
  test('a copy in another cache of the origin is not this app’s page', async () => {
    const w = worker()
    // Another app on the origin, and this app's older build before it is deleted, both hold `/`.
    for (const name of ['docs-1', 'fyrqo-1', 'fyrqo-1.pages'])
      await (await w.caches.open(name)).put('/', answer(`<p>${name}</p>`))
    w.offline()
    expect(await text(await w.fetch(ask('/')))).toBe('NO ANSWER')
    // A build file is not taken from them either: offline, there is none.
    await (await w.caches.open('docs-1')).put('/_fyrqo/app.js', answer('docs()'))
    expect(await text(await w.fetch(ask('/_fyrqo/app.js', 'router')))).toBe('NO ANSWER')
    // The worker that takes over leaves the other app's cache, and its own.
    await w.caches.open('fyrqo-2.pages')
    await w.activate()
    expect(await w.caches.keys()).toEqual(['docs-1', 'fyrqo-2.pages'])
  })

  test('the fallback page is read from the app’s cache too, and shown at the address asked for', async () => {
    const w = worker({ precache: ['/offline'], fallback: '/offline' })
    await (await w.caches.open('docs-1')).put('/offline', answer('<p>docs offline</p>'))
    w.serve(() => answer('<p>you are offline</p>'))
    await w.install()
    w.offline()
    for (const kind of ['navigate', 'router'] as const) {
      const shown = await w.fetch(ask('/never-visited', kind))
      // The client router takes the address of the answer: the fallback must not bring its own.
      expect([await text(shown), shown?.url]).toEqual(['<p>you are offline</p>', ''])
    }
    // A picture has no fallback.
    expect(await text(await w.fetch(ask('/never-seen.png', 'image')))).toBe('NO ANSWER')
  })

  test('no copy is kept for a link that is only pointed at: the network may be back when it is opened', async () => {
    const w = worker({ precache: ['/offline'], fallback: '/offline' })
    w.serve((path) => answer(`<p>${path}</p>`, { 'cache-control': 'no-cache' }))
    await w.install()
    await w.fetch(ask('/about'))
    w.offline()
    for (const [path, copy, kept] of [
      ['/about', '/about', 'no-cache'],
      ['/never-visited', '/offline', 'no-store'],
    ] as const) {
      // The browser shows what it made ahead whatever happened since. With no answer it asks again.
      const ahead = ask(path, 'navigate', { headers: { 'sec-purpose': 'prefetch;prerender' } })
      expect(await text(await w.fetch(ahead))).toBe('NO ANSWER')
      // The client router keeps no page that says `no-store`.
      const answers = [await w.fetch(ask(path, 'router')), await w.fetch(ask(path))]
      expect(answers.map((a) => a?.headers.get('cache-control'))).toEqual(['no-store', kept])
      for (const a of answers) expect(await text(a)).toBe(`<p>${copy}</p>`)
    }
  })
})

describe('offline reads honour Vary', () => {
  test('another representation of the URL is not shown as the page', async () => {
    const w = worker()
    // `/chart.svg` answers by `Accept`: a picture for an <img>, a page for a visit.
    w.serve((_, request) =>
      (request.headers.get('accept') ?? '').includes('text/html')
        ? answer('<p>chart</p>', { vary: 'Accept' })
        : answer('PICTURE', { vary: 'Accept', 'content-type': 'image/svg+xml' }),
    )
    expect(await text(await w.fetch(ask('/chart.svg', 'image')))).toBe('PICTURE')
    w.offline()
    // Only the picture was ever stored: an offline visit has no page to show, and must not show the picture.
    expect(await text(await w.fetch(ask('/chart.svg')))).toBe('NO ANSWER')
    expect(await text(await w.fetch(ask('/chart.svg', 'image')))).toBe('PICTURE')
  })

  test('a page stored for a visit, a client navigation or at install answers an offline visit', async () => {
    const w = worker({ precache: ['/start'] })
    w.serve((path, request) =>
      (request.headers.get('accept') ?? '').includes('text/html')
        ? answer(`<p>${path}</p>`, { vary: 'Accept' })
        : answer('{}', { vary: 'Accept', 'content-type': 'application/json' }),
    )
    await w.install()
    await w.fetch(ask('/visited'))
    await w.fetch(ask('/routed', 'router'))
    // One copy for both ways to ask for the page.
    await w.fetch(ask('/routed'))
    expect(w.paths()).toEqual(['/visited', '/routed'])
    w.offline()
    // Asked for at install as a page (`Accept: text/html`), so what was stored is the page, not the endpoint's JSON.
    expect(await text(await w.fetch(ask('/start')))).toBe('<p>/start</p>')
    expect(await text(await w.fetch(ask('/visited')))).toBe('<p>/visited</p>')
    expect(await text(await w.fetch(ask('/routed')))).toBe('<p>/routed</p>')
    expect(await text(await w.fetch(ask('/routed', 'router')))).toBe('<p>/routed</p>')
  })

  test('a page reached through a redirect is stored as a plain answer, which a visit can be given', async () => {
    const w = worker({ precache: ['/'] })
    // `/` redirects to `/en` for a page request (prefix localization); the worker's fetch follows it.
    w.serve(() => like(answer('<p>en</p>'), { redirected: true, url: `${ORIGIN}/en` }))
    await w.install()
    w.offline()
    const offline = await w.fetch(ask('/'))
    expect(offline?.redirected).toBe(false)
    expect(await text(offline)).toBe('<p>en</p>')
  })

  test('the browser’s languages do not tell copies of a page apart', async () => {
    const w = worker({ precache: ['/'] })
    w.serve((path) => answer(`<p>${path}</p>`, { vary: 'Accept, Accept-Language' }))
    await w.install()
    w.offline()
    // Firefox shows them to the worker with every request of a page. What the install asked for has none.
    const headers = { 'accept-language': 'es-ES,es;q=0.8' }
    expect(await text(await w.fetch(ask('/', 'navigate', { headers })))).toBe('<p>/</p>')
  })

  test('a header the page varies on, other than Accept, still has to match', async () => {
    const w = worker()
    w.serve((_, request) =>
      answer(`<p>${request.headers.get('x-tenant')}</p>`, { vary: 'Accept, X-Tenant' }),
    )
    const as = (tenant: string) => ({ headers: { 'x-tenant': tenant } })
    await w.fetch(ask('/home', 'router', as('acme')))
    w.offline()
    expect(await text(await w.fetch(ask('/home', 'navigate', as('acme'))))).toBe('<p>acme</p>')
    expect(await text(await w.fetch(ask('/home', 'navigate', as('globex'))))).toBe('NO ANSWER')
  })
})

describe('a page the app marks personal is not kept, and neither is its older copy', () => {
  const marks: Record<string, string>[] = [
    { 'cache-control': 'no-store' },
    { 'cache-control': 'private' },
    { 'cache-control': 'Private, max-age=60' },
    { 'cache-control': 'no-cache, NO-STORE' },
    { vary: 'Accept, Cookie' },
    { vary: 'Authorization' },
  ]
  for (const mark of marks)
    test(`${JSON.stringify(mark)}: not stored, and the copy from before goes`, async () => {
      const w = worker()
      w.serve(() => answer('<p>before</p>', { 'cache-control': 'no-cache', vary: 'Accept' }))
      await w.fetch(ask('/account'))
      expect(w.paths()).toEqual(['/account'])
      // The page is now personal (the visitor signed in, or the app changed its policy).
      w.serve(() => answer('<p>mine</p>', mark))
      expect(await text(await w.fetch(ask('/account')))).toBe('<p>mine</p>')
      expect(w.paths()).toEqual([])
      w.offline()
      expect(await text(await w.fetch(ask('/account')))).toBe('NO ANSWER')
    })

  test('a word that only looks like a directive does not count', async () => {
    const w = worker()
    w.serve(() => answer('<p>page</p>', { 'cache-control': 'max-age=60, x-private-beta=1' }))
    await w.fetch(ask('/beta'))
    expect(w.paths()).toEqual(['/beta'])
  })

  // The server names `Cookie` where the address leaves the language of its page to one.
  const languages: [Partial<LanguageRules>, kept: string[], own: string[]][] = [
    [{}, ['/', '/?q=1'], ['/en', '/es', '/about', '/es/about']],
    [{ neutralPaths: ['/', '/café'] }, ['/', '/café'], ['/es/caf%C3%A9', '/about']],
    [{ routing: 'prefix' }, [], ['/', '/en/about']],
    [{ routing: 'query' }, ['/about', '/about?q=1'], ['/about?lang=es']],
    [{ routing: 'domain', domains: { 'app.es': 'es' } }, ['/', '/about'], []],
    [{ routing: 'domain', domains: { 'app.test': 'en' } }, [], ['/', '/about']],
    [{ routing: 'none' }, ['/', '/about?lang=es'], []],
    [{ detect: ['url', 'header'] }, [], ['/', '/about']],
    [{ cookie: false }, [], ['/', '/about']],
  ]
  for (const [rules, kept, own] of languages)
    test(`the cookie of the language does not count, where it can say it: ${JSON.stringify(rules)}`, async () => {
      const i18n: LanguageRules = {
        routing: 'prefix-except-source',
        detect: ['url', 'cookie', 'header'],
        cookie: { name: 'fyrqo-locale', maxAge: 60 },
        domains: {},
        queryParam: 'lang',
        ...rules,
      }
      const w = worker({ language: languageByCookie(i18n) })
      const visit = async (vary: string) => {
        w.serve(() => answer('<p>page</p>', { vary }))
        for (const path of [...kept, ...own]) await w.fetch(ask(path))
        return w.paths().map(decodeURI)
      }
      expect(await visit('Accept, Cookie, Accept-Language')).toEqual(kept)
      // The app's own `Cookie` comes beside it. A picture has no language.
      expect(await visit('Cookie, Cookie, Accept-Language')).toEqual([])
      w.serve(() => answer('PICTURE', { ...PNG, vary: 'Cookie' }))
      await w.fetch(ask('/face.png', 'image'))
      expect(w.paths('files')).toEqual([])
    })

  test('an error from the server leaves the last copy for offline; a page that is gone takes it along', async () => {
    const w = worker()
    const visit = async (answered: Response) => {
      w.serve(() => answered)
      await w.fetch(ask('/news'))
      return w.paths()
    }
    expect(await visit(answer('<p>fine</p>'))).toEqual(['/news'])
    expect(await visit(answer('down', {}, 503))).toEqual(['/news'])
    // The way to the sign-in, or nothing there: the page in the cache is no longer the visitor's to see.
    for (const gone of [redirected(), ...[401, 403, 404, 410].map((s) => answer('', {}, s))]) {
      expect(await visit(gone)).toEqual([])
      expect(await visit(answer('<p>fine</p>'))).toEqual(['/news'])
    }
  })
})

describe('a page that comes with a new cookie for the session is kept as what it is without', () => {
  const own = { 'cache-control': 'private, no-cache' }
  /** Every page of a server that renews the session with its first answer. */
  const renewing = (headers: Record<string, string>): Server => {
    let renewed = false
    return (path) => {
      const page = answer(`<p>${path}</p>`, headers)
      if (renewed) return page
      renewed = true
      return like(withCookie(page, 'sid=2'), { type: 'basic' })
    }
  }
  for (const [headers, personal, kept] of [
    [{}, false, 'pages'],
    [own, false, undefined],
    [own, true, 'personal'],
  ] as const)
    test(`${JSON.stringify(headers)}: ${kept ?? 'not kept'}`, async () => {
      const w = worker({ sessions: true, keepPersonalPages: personal })
      w.serve((path) => answer(`<p>${path}</p>`, headers))
      await w.fetch(ask('/news'))
      for (const kind of ['navigate', 'router'] as const) {
        w.log.length = 0
        w.serve(renewing(headers))
        expect(await text(await w.fetch(ask('/news', kind)))).toBe('<p>/news</p>')
        // Asked for once more where there is a copy to lose.
        expect(w.log).toEqual(kept ? ['/news', '/news'] : ['/news'])
        expect([...w.paths('pages'), ...w.paths('personal')]).toEqual(kept ? ['/news'] : [])
        if (kept) expect(w.paths(kept)).toEqual(['/news'])
      }
      // One that was never here is kept as well where pages of the visitor's own are.
      w.serve(renewing(headers))
      await w.fetch(ask('/today'))
      expect(w.paths('personal')).toEqual(personal ? ['/news', '/today'] : [])
    })

  test('its copy stays when the network goes before the second answer, and at the next visit', async () => {
    const w = worker({ sessions: true })
    w.serve(() => answer('<p>news</p>'))
    await w.fetch(ask('/news'))
    const first = renewing({})
    let answers = 1
    w.serve((...asked) => (answers-- > 0 ? first(...asked) : undefined))
    await w.fetch(ask('/news'))
    expect(w.paths()).toEqual(['/news'])
    w.serve(renewing({}))
    await w.fetch(ask('/news'))
    expect(w.paths()).toEqual(['/news'])
  })

  test('an app that changes the session at every request is asked once for each page', async () => {
    for (const keepPersonalPages of [false, true]) {
      const w = worker({ sessions: true, keepPersonalPages })
      const page = (path: string) => withCookie(answer(`<p>${path}</p>`), 'seen=2')
      w.serve((path) => like(page(path), { type: 'basic' }))
      for (const path of ['/', '/news', '/account', '/news']) await w.fetch(ask(path))
      expect(w.log).toEqual(['/', '/news', '/account', '/news'])
    }
  })

  test('one that says `no-store` itself says it again: it is not kept, and not asked for each time', async () => {
    const w = worker({ sessions: true, keepPersonalPages: true })
    w.serve(() => answer('<p>Ada</p>', own))
    await w.fetch(ask('/account'))
    w.log.length = 0
    w.serve((path) => answer(`<p>${path}</p>`, { 'cache-control': 'private, no-store' }))
    for (let visits = 0; visits < 3; visits++) await w.fetch(ask('/pin'))
    expect(w.log).toEqual(['/pin', '/pin', '/pin', '/pin'])
    expect(w.paths('personal')).toEqual(['/account'])
    // Without sessions nobody but the app says so.
    const plain = worker()
    plain.serve(renewing({}))
    await plain.fetch(ask('/news'))
    expect(plain.log).toEqual(['/news'])
  })

  test('one that began or ended a session is not asked for again: its link may work only once', async () => {
    const w = worker({ sessions: true })
    const page = () => answer('<p>Welcome</p>', { 'x-fyrqo-nav': 'session' })
    w.serve(() => like(withCookie(page(), 'sid=2'), { type: 'basic' }))
    for (const kind of ['navigate', 'router'] as const) await w.fetch(ask('/sign-in?code=1', kind))
    expect(w.log).toEqual(['/sign-in?code=1', '/sign-in?code=1'])
    expect(w.paths()).toEqual([])
  })
})

describe('the precached pages are nobody’s', () => {
  /** Everybody's start page, and one with the name of who is signed in. */
  const start: Server = (path, _, anonymous) =>
    path === '/' && !anonymous
      ? answer('<p>Ada</p>', { 'cache-control': 'private, no-cache' })
      : answer(`<p>${path}</p>`)

  test('a visitor who is signed in at the install gets the page without their name for offline', async () => {
    const w = worker({ precache: ['/', '/about'] })
    w.serve(start)
    await w.install()
    expect(w.log).toEqual(['/', '/about', 'anonymous /', 'active'])
    // Their visits leave it as it is.
    expect(await text(await w.fetch(ask('/')))).toBe('<p>Ada</p>')
    expect(w.log.filter((line) => line === 'anonymous /')).toHaveLength(1)
    expect(w.paths()).toEqual([])
    w.offline()
    expect(await text(await w.fetch(ask('/')))).toBe('<p>/</p>')
  })

  test('one who signs in later has the copy from the install replaced, once', async () => {
    const w = worker({ precache: ['/'] })
    // A server that did not say yet that the page was personal.
    w.serve(() => answer('<p>Ada, unmarked</p>'))
    await w.install()
    w.serve(start)
    await w.fetch(ask('/'))
    await w.fetch(ask('/', 'router'))
    expect(w.log).toEqual(['/', 'active', '/', 'anonymous /', '/'])
    w.offline()
    expect(await text(await w.fetch(ask('/')))).toBe('<p>/</p>')
  })

  test('a page that nobody sees without signing in is left out, and the console says so', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const w = worker({ precache: ['/', '/about', '/typo'] })
      w.serve((path, _, anonymous) => {
        if (path === '/typo') return answer('', {}, 404)
        if (path === '/about') return answer('<p>about</p>')
        return anonymous ? redirected() : answer('<p>Ada</p>', { 'cache-control': 'private' })
      })
      await w.install()
      expect(w.paths('')).toEqual(['/about'])
      expect(warn.mock.calls.map(([line]) => String(line).split(':')[0])).toEqual([
        '[fyrqo] /typo is not kept for offline',
        '[fyrqo] / is not kept for offline',
      ])
    } finally {
      warn.mockRestore()
    }
  })
})

describe('a new version is stored completely before the one before it goes', () => {
  const files: Record<string, string> = {
    '/': '<script src="/_fyrqo/app.js"></script><img src="/logo.png">',
    '/_fyrqo/app.js': 'import"./shared.js"',
    '/_fyrqo/shared.js': 'x()',
    '/logo.png': 'LOGO',
  }
  /** The files above, but for `path`. */
  const without =
    (path: string, instead?: () => Response): Server =>
    (asked) =>
      asked === path ? instead?.() : answer(files[asked] ?? '')

  for (const path of ['/', '/_fyrqo/app.js', '/_fyrqo/shared.js'])
    test(`${path} does not arrive: the install fails, and the old version stays`, async () => {
      for (const instead of [undefined, () => answer('starting', {}, 502)]) {
        const w = worker({ precache: ['/'] })
        await (await w.caches.open('fyrqo-1')).put('/', answer('<p>old</p>'))
        w.serve(without(path, instead))
        expect(w.install()).rejects.toThrow()
        await w.install().catch(() => {})
        expect(w.log).not.toContain('active')
        expect(await w.caches.keys()).toEqual(['fyrqo-1'])
        // The browser tries again.
        w.serve(without(''))
        await w.install()
        expect(w.log.at(-1)).toBe('active')
        expect(w.paths('').sort()).toEqual(Object.keys(files).sort())
      }
    })

  test('a full disk fails it too; a picture that does not arrive, or a file that is not there, does not', async () => {
    const full = worker({ precache: ['/'] })
    full.serve(without(''))
    const cache = await full.caches.open('fyrqo-2')
    cache.put = () => Promise.reject(new DOMException('full', 'QuotaExceededError'))
    expect(full.install()).rejects.toThrow('full')
    for (const [server, stored] of [
      [without('/logo.png'), ['/', '/_fyrqo/app.js', '/_fyrqo/shared.js']],
      [
        without('/_fyrqo/shared.js', () => answer('', {}, 404)),
        ['/', '/_fyrqo/app.js', '/logo.png'],
      ],
    ] as const) {
      const w = worker({ precache: ['/'] })
      w.serve(server)
      await w.install()
      expect(w.paths('').sort()).toEqual([...stored])
    }
  })

  test('on a full disk what was visited with the version before makes room for the next one', async () => {
    const w = worker({ precache: ['/'] })
    const before = {
      'fyrqo-1': ['/', '/_fyrqo/old.js', '/news', '/a.png'],
      'fyrqo-1.pages': ['/about'],
    }
    for (const [name, paths] of Object.entries(before))
      for (const path of paths) await (await w.caches.open(name)).put(path, answer(path))
    const next = await w.caches.open('fyrqo-2')
    const put = next.put.bind(next)
    let room = 0
    next.put = async (request, response) => {
      const all = [...w.caches.named.values()].flatMap(({ entries }) => entries)
      if (all.length >= room) throw new DOMException('full', 'QuotaExceededError')
      await put(request, response)
    }
    w.serve(without(''))
    // Too little for this version, whatever goes: the one before keeps its start page and its code.
    room = 4
    expect(await w.install().catch(String)).toContain('full')
    expect(w.log).not.toContain('active')
    const old = (await (await w.caches.open('fyrqo-1')).keys()).map(
      ({ url }) => new URL(url).pathname,
    )
    expect(old).toEqual(['/', '/_fyrqo/old.js'])
    next.entries = []
    await (await w.caches.open('fyrqo-1')).put('/news', answer('/news'))
    room = 6
    await w.install()
    expect(w.log.at(-1)).toBe('active')
    expect(w.paths('').sort()).toEqual(Object.keys(files).sort())
  })
})

describe('only pages and files of the app are stored, and so many of them', () => {
  test('a download is not, whatever says that it is one', async () => {
    const w = worker()
    const downloads = [
      { 'content-type': 'application/octet-stream' },
      { 'content-type': 'text/csv; charset=utf-8' },
      { 'content-disposition': 'attachment; filename="invoice.html"' },
    ]
    for (const headers of downloads) {
      w.serve(() => answer('data', headers))
      expect(await text(await w.fetch(ask(`/export?${Object.values(headers)[0]}`)))).toBe('data')
    }
    // An endpoint's picture is data as well: a file has a name.
    w.serve(() => answer('PICTURE', PNG))
    await w.fetch(ask('/api/photo/3', 'image'))
    await w.fetch(ask('/photo.png', 'image'))
    expect([w.paths(), w.paths('files')]).toEqual([[], ['/photo.png']])
  })

  test('the oldest go when there are too many, or they take too much', async () => {
    const w = worker({ precache: ['/'], maxEntries: 3, maxBytes: 100 })
    let size = 10
    w.serve((path) => answer('x'.repeat(size), path.endsWith('.png') ? PNG : {}))
    await w.install()
    for (const n of [1, 2, 3, 1, 4]) await w.fetch(ask(`/search?q=${n}`))
    // The second visit made `q=1` younger than `q=3`.
    expect(w.paths()).toEqual(['/search?q=3', '/search?q=1', '/search?q=4'])
    size = 85
    await w.fetch(ask('/long'))
    expect(w.paths()).toEqual(['/search?q=4', '/long'])
    // One that is larger than all may be together leaves the others in place.
    size = 101
    await w.fetch(ask('/longer'))
    expect(w.paths()).toEqual(['/search?q=4', '/long'])
    // The pictures have the same room of their own, those of the build too; its code and the start page stay.
    size = 40
    for (const path of ['/a.png', '/_fyrqo/b.png', '/_fyrqo/c.js', '/_fyrqo/d.png'])
      await w.fetch(ask(path, 'image'))
    expect(w.paths('files')).toEqual(['/_fyrqo/b.png', '/_fyrqo/d.png'])
    expect(w.paths('')).toEqual(['/', '/_fyrqo/c.js'])
    w.offline()
    expect(await text(await w.fetch(ask('/_fyrqo/d.png', 'image')))).toHaveLength(40)
  })

  test('a page that is read every day is not the oldest, also where a new copy takes the old one’s place', async () => {
    const w = worker({ maxEntries: 3 })
    const pages = await w.caches.open('fyrqo-2.pages')
    const put = pages.put.bind(pages)
    // As WebKit does. The specification has it at the end.
    pages.put = async (input, response) => {
      const url = typeof input === 'string' ? input : input.url
      const place = pages.entries.findIndex(({ request }) => request.url === url)
      await put(input, response)
      if (place >= 0) pages.entries.splice(place, 0, ...pages.entries.splice(-1))
    }
    w.serve(() => answer('page'))
    for (const path of ['/daily', '/b', '/c', '/daily', '/d']) {
      await w.fetch(ask(path))
      await Bun.sleep(2)
    }
    expect(w.paths()).toEqual(['/daily', '/c', '/d'])
  })

  test('copies of a day when the clock was ahead are the first to go', async () => {
    const w = worker({ maxEntries: 2 })
    w.serve(() => answer('page'))
    const clock = spyOn(Date, 'now')
    try {
      clock.mockReturnValue(2_000_000)
      await w.fetch(ask('/tomorrow'))
      clock.mockReturnValue(1_000_000)
      for (const path of ['/a', '/b']) await w.fetch(ask(path))
    } finally {
      clock.mockRestore()
    }
    expect(w.paths()).toEqual(['/a', '/b'])
  })

  test('on a full disk the older copy of a page stays: nothing goes before the new one is stored', async () => {
    const w = worker()
    const pages = await w.caches.open('fyrqo-2.pages')
    w.serve(() => answer('before'))
    await w.fetch(ask('/news'))
    pages.put = () => Promise.reject(new DOMException('full', 'QuotaExceededError'))
    w.serve(() => answer('now'))
    await w.fetch(ask('/news'))
    w.offline()
    expect(await text(await w.fetch(ask('/news')))).toBe('before')
  })

  test('the copies are looked through once for all the pictures of a page, not for each', async () => {
    const w = worker({ maxEntries: 5 })
    w.serve(() => answer('PNG', PNG))
    const files = await w.caches.open('fyrqo-2.files')
    const keys = spyOn(files, 'keys')
    await Promise.all(Array.from({ length: 40 }, (_, i) => w.fetch(ask(`/${i}.png`, 'image'))))
    expect(w.paths('files')).toEqual([35, 36, 37, 38, 39].map((i) => `/${i}.png`))
    expect(keys.mock.calls.length).toBeLessThan(5)
  })

  test('a picture that never ends, as a camera sends it, is not read past the limit', async () => {
    const w = worker({ maxBytes: 10_000 })
    let sent = 0
    let live = true
    const camera = new ReadableStream<Uint8Array>({
      async pull(out) {
        await Bun.sleep(0)
        if (!live) return out.close()
        out.enqueue(new Uint8Array(1000))
        sent += 1
      },
    })
    w.serve(() => like(new Response(camera, { headers: PNG }), { type: 'basic' }))
    const read = w.fetch(ask('/camera.png', 'image')).then(() => sent)
    const late = Bun.sleep(300).then(() => 'still reading')
    const seen = await Promise.race([read, late])
    live = false
    expect(seen).toBeLessThan(20)
    expect(w.paths('files')).toEqual([])
  })
})

describe('`keepPersonalPages`: a visitor’s own pages open offline until they sign out', () => {
  const SESSION = { 'x-fyrqo-nav': 'session' }
  /** A worker that has kept `/account` and `/orders` of a visitor, and `/about` of everybody. */
  async function visited(options: Partial<WorkerOptions> = {}) {
    const w = worker({ keepPersonalPages: true, sessions: true, ...options })
    w.serve((path) =>
      answer(`<p>${path}</p>`, path === '/about' ? {} : { 'cache-control': 'private, no-cache' }),
    )
    for (const path of ['/account', '/orders', '/about']) await w.fetch(ask(path))
    expect([w.paths('personal'), w.paths()]).toEqual([['/account', '/orders'], ['/about']])
    return w
  }
  const post = (path: string, kind: Kind, headers: Record<string, string> = {}): Request =>
    ask(path, kind, { method: 'POST', headers, body: 'x' })

  test('they are kept apart from everybody’s, and never one with `no-store`', async () => {
    const w = await visited()
    w.serve(() => answer('<p>pin</p>', { 'cache-control': 'private, no-store' }))
    await w.fetch(ask('/pin'))
    await w.fetch(ask('/orders'))
    expect(w.paths('personal')).toEqual(['/account'])
    w.offline()
    expect(await text(await w.fetch(ask('/account')))).toBe('<p>/account</p>')
    // Without the option nothing of a request that is no `GET` passes through the worker.
    expect(await worker().fetch(post('/logout', 'router'))).toBeUndefined()
  })

  const signOuts: [how: string, request: Request, response: () => Response][] = [
    ['a form of the page', post('/logout', 'navigate'), redirected],
    [
      'a form of the client router',
      post('/logout', 'router', { 'x-fyrqo-nav': '1' }),
      () => like(new Response(null, { status: 204, headers: SESSION }), { type: 'basic' }),
    ],
    ['a link of the client router', ask('/logout', 'router'), () => answer('', SESSION)],
    ['a call of the app', post('/api/logout', 'router'), () => answer('{}', SESSION)],
    [
      'a call that was redirected',
      post('/api/logout', 'router'),
      () => like(answer('<p>bye</p>'), { redirected: true }),
    ],
    [
      'a server that lets the browser forget the site',
      post('/api/logout', 'router', { 'content-type': 'application/json' }),
      () => answer('{}', { 'clear-site-data': '"cache"' }),
    ],
    [
      'a server that takes the browser’s cookies back',
      post('/api/logout', 'router', { 'content-type': 'application/json' }),
      () => answer('{}', { 'clear-site-data': '"cookies"' }),
    ],
    ['a visit that leads to the sign-in', ask('/account'), redirected],
    ['a visit that is refused', ask('/account'), () => answer('', {}, 401)],
    ['a page that is everybody’s again', ask('/orders'), () => answer('<p>Welcome</p>')],
  ]
  for (const [how, request, response] of signOuts)
    test(`they go with ${how}`, async () => {
      const w = await visited()
      w.serve(response)
      await w.fetch(request)
      expect(w.paths('personal')).toEqual([])
      // Everybody's stay.
      expect(w.paths()).toContain('/about')
    })

  test('they stay when nothing says that the visitor left', async () => {
    const w = await visited()
    w.serve(() => like(answer('<p>saved</p>'), { redirected: true }))
    // The server tells the client router of a session that ends: a redirect alone says nothing.
    await w.fetch(post('/orders', 'router', { 'x-fyrqo-nav': '1' }))
    w.serve(() => answer('{}'))
    await w.fetch(post('/api/cart', 'router', { 'content-type': 'application/json' }))
    // An upload is not even seen: the page watches its progress.
    const upload = post('/api/files', 'router', { 'content-type': 'image/png' })
    expect(await w.fetch(upload)).toBeUndefined()
    w.serve(() => answer('', {}, 404))
    await w.fetch(ask('/orders'))
    expect(w.paths('personal')).toEqual(['/account'])
    // An app with sessions of its own is told nothing: there, a redirect may hide the sign-out.
    const own = await visited({ sessions: false })
    own.serve(() => like(answer('<p>saved</p>'), { redirected: true }))
    await own.fetch(post('/orders', 'router', { 'x-fyrqo-nav': '1' }))
    expect(own.paths('personal')).toEqual([])
  })

  test('a page that was on its way at the sign-out is not stored after it', async () => {
    const w = await visited()
    // Its headers are there, the end of its body is not yet.
    let arrive = () => {}
    const body = new ReadableStream<Uint8Array>({
      start(out) {
        out.enqueue(new TextEncoder().encode('<p>Ada</p>'))
        arrive = () => out.close()
      },
    })
    const headers = { 'content-type': 'text/html', 'cache-control': 'private' }
    w.serve(() => like(new Response(body, { headers }), { type: 'basic' }))
    const visit = w.fetch(ask('/late'))
    await Bun.sleep(0)
    w.serve(() => answer('{}', SESSION))
    await w.fetch(post('/api/logout', 'router'))
    arrive()
    await visit
    expect(w.paths('personal')).toEqual([])
  })
})
