import { describe, expect, test } from 'bun:test'
import { serviceWorker } from '../../src/cli/pwa.ts'

/**
 * The generated worker, run against a Cache Storage that matches as the specification says
 * (https://w3c.github.io/ServiceWorker/#request-matches-cached-item): same URL, `GET`, and for every header the
 * stored response names in `Vary`, the same value in the stored request and the asking one.
 */
const ORIGIN = 'https://app.test'

interface MatchOptions {
  ignoreVary?: boolean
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
    if (!stored) return undefined
    // A stored response keeps how it was reached (`clone()` of a test double does not).
    const copy = stored.clone()
    Object.defineProperty(copy, 'redirected', { value: stored.redirected })
    return copy
  }
  async put(input: Request | string, response: Response): Promise<void> {
    const request = this.request(input)
    this.entries = this.entries.filter((e) => !this.matches(e, request))
    this.entries.push({ request, response })
  }
  async delete(input: Request | string, o?: MatchOptions): Promise<boolean> {
    const asked = this.request(input)
    const before = this.entries.length
    this.entries = this.entries.filter((e) => !this.matches(e, asked, o))
    return this.entries.length < before
  }
  paths(): string[] {
    return this.entries.map((e) => new URL(e.request.url).pathname)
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
  /** Every cache of the origin, in the order they were made: what `caches.match()` searches. */
  async match(input: Request | string, o?: MatchOptions): Promise<Response | undefined> {
    for (const cache of this.named.values()) {
      const hit = await cache.match(input, o)
      if (hit) return hit
    }
    return undefined
  }
  async keys(): Promise<string[]> {
    return [...this.named.keys()]
  }
  async delete(name: string): Promise<boolean> {
    return this.named.delete(name)
  }
}

/** A same-origin response, as a worker's `fetch()` gives it. */
function answer(body: string, headers: Record<string, string> = {}, status = 200): Response {
  const r = new Response(body, { status, headers })
  Object.defineProperty(r, 'type', { value: 'basic' })
  return r
}

/** A request as the browser hands it to the worker: a navigation, or a subresource by its destination. */
function ask(
  path: string,
  kind: 'navigate' | 'router' | 'image' = 'navigate',
  headers: Record<string, string> = {},
): Request {
  const accept = {
    navigate: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    router: 'text/html',
    image: 'image/avif,image/webp,*/*;q=0.8',
  }[kind]
  const request = new Request(ORIGIN + path, { headers: { accept, ...headers } })
  Object.defineProperty(request, 'mode', { value: kind === 'navigate' ? 'navigate' : 'cors' })
  Object.defineProperty(request, 'destination', {
    value: kind === 'image' ? 'image' : kind === 'navigate' ? 'document' : '',
  })
  return request
}

type Server = (request: Request) => Response | undefined

/** Loads the worker with its own Cache Storage and a network that `server` answers (`undefined`: offline). */
function worker(options: { precache?: string[]; fallback?: string } = {}) {
  const sw = serviceWorker({
    cache: 'fyrqo-2',
    precache: options.precache ?? [],
    ...(options.fallback ? { fallback: options.fallback } : {}),
    assetsPrefix: '/_fyrqo/',
  })
  const caches = new FakeCacheStorage()
  const listeners = new Map<string, (e: unknown) => void>()
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, f: (e: unknown) => void) => listeners.set(type, f),
    skipWaiting: () => Promise.resolve(),
    clients: { claim: () => Promise.resolve() },
  }
  let server: Server = () => undefined
  const fetch = async (input: Request | string): Promise<Response> => {
    const request = typeof input === 'string' ? new Request(new URL(input, ORIGIN)) : input
    const response = server(request)
    if (!response) throw new TypeError('Failed to fetch')
    return response
  }
  new Function('self', 'caches', 'fetch', sw)(self, caches, fetch)
  return {
    caches,
    app: () => caches.open('fyrqo-2'),
    serve(next: Server) {
      server = next
    },
    offline() {
      server = () => undefined
    },
    /** What the page gets for `request`; `undefined` when the worker leaves it to the browser. */
    async fetch(request: Request): Promise<Response | undefined> {
      let response: Promise<Response> | undefined
      listeners.get('fetch')?.({ request, respondWith: (r: Promise<Response>) => (response = r) })
      // A rejected answer is a network error for the page.
      const settled = await response?.catch(() => undefined)
      // The worker stores a copy without making the page wait: let that finish.
      await Bun.sleep(0)
      return settled
    },
    async install(): Promise<void> {
      let done: Promise<unknown> = Promise.resolve()
      listeners.get('install')?.({ waitUntil: (p: Promise<unknown>) => (done = p) })
      await done
    },
  }
}

const text = async (response: Response | undefined): Promise<string> =>
  response && response.type !== 'error' ? response.text() : 'NO ANSWER'

describe('offline reads come from the app’s own cache', () => {
  test('a copy in another cache of the origin is not this app’s page', async () => {
    const w = worker()
    // Another app on the origin, and this app's older build before it is deleted, both hold `/`.
    for (const name of ['docs-1', 'fyrqo-1'])
      await (await w.caches.open(name)).put('/', answer(`<p>${name}</p>`))
    w.offline()
    expect(await text(await w.fetch(ask('/')))).toBe('NO ANSWER')
    // A build file is not taken from them either: offline, there is none.
    await (await w.caches.open('docs-1')).put('/_fyrqo/app.js', answer('docs()'))
    expect(await text(await w.fetch(ask('/_fyrqo/app.js', 'router')))).toBe('NO ANSWER')
  })

  test('the fallback page is read from the app’s cache too', async () => {
    const w = worker({ precache: ['/offline'], fallback: '/offline' })
    await (await w.caches.open('docs-1')).put('/offline', answer('<p>docs offline</p>'))
    w.serve(() => answer('<p>you are offline</p>'))
    await w.install()
    w.offline()
    expect(await text(await w.fetch(ask('/never-visited')))).toBe('<p>you are offline</p>')
  })
})

describe('offline reads honour Vary', () => {
  test('another representation of the URL is not shown as the page', async () => {
    const w = worker()
    // `/report` answers by `Accept`: a chart for an <img>, a page for a visit.
    w.serve((request) =>
      (request.headers.get('accept') ?? '').includes('text/html')
        ? answer('<p>report</p>', { vary: 'Accept' })
        : answer('PNG', { vary: 'Accept', 'content-type': 'image/png' }),
    )
    expect(await text(await w.fetch(ask('/report', 'image')))).toBe('PNG')
    w.offline()
    // Only the picture was ever stored: an offline visit has no page to show, and must not show the picture.
    expect(await text(await w.fetch(ask('/report')))).toBe('NO ANSWER')
    expect(await text(await w.fetch(ask('/report', 'image')))).toBe('PNG')
  })

  test('a page stored for a visit, a client navigation or at install answers an offline visit', async () => {
    const w = worker({ precache: ['/start'] })
    const page = (request: Request): Response =>
      (request.headers.get('accept') ?? '').includes('text/html')
        ? answer(`<p>${new URL(request.url).pathname}</p>`, { vary: 'Accept' })
        : answer('{}', { vary: 'Accept', 'content-type': 'application/json' })
    w.serve(page)
    await w.install()
    await w.fetch(ask('/visited'))
    await w.fetch(ask('/routed', 'router'))
    w.offline()
    // Asked for at install as a page (`Accept: text/html`), so what was stored is the page, not the endpoint's JSON.
    expect(await text(await w.fetch(ask('/start')))).toBe('<p>/start</p>')
    expect(await text(await w.fetch(ask('/visited')))).toBe('<p>/visited</p>')
    // The router asked with `Accept: text/html`; a full visit offline asks for the same representation.
    expect(await text(await w.fetch(ask('/routed')))).toBe('<p>/routed</p>')
    expect(await text(await w.fetch(ask('/routed', 'router')))).toBe('<p>/routed</p>')
  })

  test('a page reached through a redirect is stored as a plain answer, which a visit can be given', async () => {
    const w = worker({ precache: ['/'] })
    // `/` redirects to `/en` for a page request (prefix localization); the worker's fetch follows it.
    w.serve(() => {
      const r = answer('<p>en</p>')
      Object.defineProperty(r, 'redirected', { value: true })
      return r
    })
    await w.install()
    w.offline()
    const offline = await w.fetch(ask('/'))
    expect(offline?.redirected).toBe(false)
    expect(await text(offline)).toBe('<p>en</p>')
  })

  test('a header the page varies on, other than Accept, still has to match', async () => {
    const w = worker()
    w.serve((request) =>
      answer(`<p>${request.headers.get('x-tenant')}</p>`, { vary: 'Accept, X-Tenant' }),
    )
    await w.fetch(ask('/home', 'router', { 'x-tenant': 'acme' }))
    w.offline()
    expect(await text(await w.fetch(ask('/home', 'navigate', { 'x-tenant': 'acme' })))).toBe(
      '<p>acme</p>',
    )
    expect(await text(await w.fetch(ask('/home', 'navigate', { 'x-tenant': 'globex' })))).toBe(
      'NO ANSWER',
    )
  })
})

describe('a page the app marks personal is not kept, and neither is its older copy', () => {
  for (const policy of ['no-store', 'private', 'Private, max-age=60', 'no-cache, NO-STORE'])
    test(`${policy}: not stored, and the copy from before goes`, async () => {
      const w = worker({ fallback: '/offline' })
      let cacheControl = 'no-cache'
      w.serve(() =>
        answer(`<p>${cacheControl}</p>`, { 'cache-control': cacheControl, vary: 'Accept' }),
      )
      // Two stored representations of the URL: the visit's and the client router's.
      await w.fetch(ask('/account'))
      await w.fetch(ask('/account', 'router'))
      expect((await w.app()).paths()).toEqual(['/account', '/account'])
      // The page is now personal (the visitor signed in, or the app changed its policy).
      cacheControl = policy
      expect(await text(await w.fetch(ask('/account')))).toBe(`<p>${policy}</p>`)
      expect((await w.app()).paths()).toEqual([])
      w.offline()
      expect(await text(await w.fetch(ask('/account')))).toBe('NO ANSWER')
    })

  test('a word that only looks like a directive does not count', async () => {
    const w = worker()
    w.serve(() => answer('<p>page</p>', { 'cache-control': 'max-age=60, x-private-beta=1' }))
    await w.fetch(ask('/beta'))
    expect((await w.app()).paths()).toEqual(['/beta'])
  })

  test('an error from the server leaves the last copy for offline', async () => {
    const w = worker()
    w.serve(() => answer('<p>fine</p>'))
    await w.fetch(ask('/news'))
    w.serve(() => answer('down', {}, 503))
    await w.fetch(ask('/news'))
    w.offline()
    expect(await text(await w.fetch(ask('/news')))).toBe('<p>fine</p>')
  })

  test('install: a precache page that became personal is skipped and its copy in this cache removed', async () => {
    const w = worker({ precache: ['/', '/about'] })
    await (await w.app()).put('/', answer('<p>old start</p>'))
    w.serve((request) =>
      new URL(request.url).pathname === '/'
        ? answer('<p>mine</p>', { 'cache-control': 'private' })
        : answer('<p>about</p>'),
    )
    await w.install()
    expect((await w.app()).paths()).toEqual(['/about'])
  })
})
