import { expect, test } from 'bun:test'
import type { EndpointModule, PageModule, RouteDef } from '#router'
import { cacheControlOf, derivedCacheControl, revalidateOf, revalidateRule } from '#router'
import type { CacheEntry, CacheStore } from '../../src/server/cache.ts'
import { createHandler, revalidatePath, revalidateTag } from '../../src/server/index.ts'
import { SSRNode } from '../../src/server/runtime.ts'

const manifest = { islands: {}, loader: '' }
const html = (path: string): Request =>
  new Request(`http://localhost${path}`, { headers: { accept: 'text/html' } })
const api = (path: string): Request => new Request(`http://localhost${path}`)
const state = (r: Response) => r.headers.get('x-fyrqo-cache')

/** A page and an endpoint that count their renders. */
function app(
  page: Partial<PageModule>,
  endpoint: Partial<EndpointModule>,
  options: Parameters<typeof createHandler>[0]['options'] = {},
  seed?: Record<string, CacheEntry>,
) {
  const n = { page: 0, api: 0 }
  const routes: RouteDef[] = [
    {
      id: '/news',
      pattern: '/news',
      layouts: [],
      page: {
        loader: () => ++n.page,
        default: (p) => new SSRNode(`<p>page ${p.data as number}</p>`) as never,
        ...page,
      },
    },
    {
      id: '/api/news',
      pattern: '/api/news',
      layouts: [],
      endpoint: { GET: () => Response.json({ n: ++n.api }), ...endpoint },
    },
  ]
  const handler = createHandler({ routes, manifest, options, ...(seed ? { seed } : {}) })
  return { handler, n }
}

test('the options resolve the same way for every route', () => {
  expect(cacheControlOf(false)).toBe('no-store')
  expect(cacheControlOf('private')).toBe('private')
  expect(
    cacheControlOf({ public: true, maxAge: 300, sMaxAge: 600, staleWhileRevalidate: 60 }),
  ).toBe('public, max-age=300, s-maxage=600, stale-while-revalidate=60')
  expect(revalidateRule(60, 86_400)).toEqual({ fresh: 60, stale: 86_400, tags: [] })
  expect(revalidateRule({ after: 60, stale: false }, 86_400)).toEqual({
    fresh: 60,
    stale: 0,
    tags: [],
  })
  const every = revalidateRule({ every: 30, tags: ['news'] }, 10)
  expect(every).toEqual({ fresh: 30, stale: 10, every: 30, tags: ['news'] })
  expect(derivedCacheControl(every ?? { fresh: 0, stale: 0, tags: [] })).toBe(
    'public, max-age=0, s-maxage=30, stale-while-revalidate=10',
  )
  expect(revalidateOf({ after: 1, bogus: 2 })).toBeUndefined()
})

test('a GET endpoint with revalidate is cached apart from the page at its URL, and only GET', async () => {
  const { handler, n } = app({ revalidate: 60 }, { revalidate: 60 })
  expect(state(await handler(api('/api/news')))).toBe('MISS')
  const hit = await handler(api('/api/news'))
  expect(state(hit)).toBe('HIT')
  expect(await hit.json()).toEqual({ n: 1 })
  expect(hit.headers.get('cache-control')).toBe(
    'public, max-age=0, s-maxage=60, stale-while-revalidate=86400',
  )
  expect(state(await handler(html('/news')))).toBe('MISS')
  expect(n).toEqual({ page: 1, api: 1 })
  // revalidatePath reaches the endpoint's copy too.
  await revalidatePath('/api/news')
  expect(state(await handler(api('/api/news')))).toBe('MISS')
  const post = await handler(new Request('http://localhost/api/news', { method: 'POST' }))
  expect(post.status).toBe(405)
})

test('`cache` wins over the derived header; `false` is no-store, and never stored', async () => {
  const own = app({ revalidate: 60, cache: { public: true, maxAge: 5 } }, {})
  const res = await own.handler(html('/news'))
  expect(state(res)).toBe('MISS')
  expect(res.headers.get('cache-control')).toBe('public, max-age=5')
  const off = app({ revalidate: 60, cache: false }, { cache: { private: true, maxAge: 9 } })
  const page = await off.handler(html('/news'))
  expect(state(page)).toBeNull()
  expect(page.headers.get('cache-control')).toBe('no-store')
  // An endpoint without revalidate gets its `cache` when the handler sets none.
  expect((await off.handler(api('/api/news'))).headers.get('cache-control')).toBe(
    'private, max-age=9',
  )
})

test('stale: the route’s, else app.revalidate.stale; false waits for the fresh copy', async () => {
  const short = app(
    { revalidate: { after: 0.03, stale: false } },
    {},
    { revalidate: { stale: 60 } },
  )
  await short.handler(html('/news'))
  await Bun.sleep(40)
  expect(state(await short.handler(html('/news')))).toBe('MISS')
  const byApp = app({ revalidate: 0.03 }, {}, { revalidate: { stale: false } })
  const first = await byApp.handler(html('/news'))
  expect(first.headers.get('cache-control')).toBe('public, max-age=0, s-maxage=0.03')
  await Bun.sleep(40)
  expect(state(await byApp.handler(html('/news')))).toBe('MISS')
})

test('revalidateTag drops the copies of the routes with that tag, and no others', async () => {
  const { handler, n } = app(
    { revalidate: { after: 3600, tags: ['news'] } },
    { revalidate: { after: 3600, tags: ['feed'] } },
  )
  await handler(html('/news'))
  await handler(api('/api/news'))
  await revalidateTag('news')
  expect(state(await handler(html('/news')))).toBe('MISS')
  expect(state(await handler(api('/api/news')))).toBe('HIT')
  expect(n).toEqual({ page: 2, api: 1 })
})

test('revalidateTag reaches every copy of a store that holds more of them than the server remembers', async () => {
  const kept = new Map<string, CacheEntry>()
  const store: CacheStore = {
    get: (key) => kept.get(key),
    set: (key, entry) => void kept.set(key, entry),
    delete: (key) => void kept.delete(key),
  }
  const { handler, n } = app(
    { revalidate: { tags: ['news'] } },
    { revalidate: { tags: ['feed'] } },
    { cache: { store, maxEntries: 5 } },
  )
  const pages = Array.from({ length: 12 }, (_, i) => `/news?page=${i}`)
  for (const path of pages) await handler(html(path))
  await handler(api('/api/news'))
  await Bun.sleep(2)
  await revalidateTag('news')
  const again = async () => Promise.all(pages.map(async (path) => state(await handler(html(path)))))
  expect(await again()).toEqual(pages.map(() => 'MISS'))
  expect(await again()).toEqual(pages.map(() => 'HIT'))
  expect(state(await handler(api('/api/news')))).toBe('HIT')
  expect(n).toEqual({ page: 24, api: 1 })
})

/** A host that keeps time: the test runs its timers. */
function keepsTime() {
  const timers: (() => void)[] = []
  const platform = {
    timer: (_ms: number, run: () => void) => {
      timers.push(run)
      return () => {}
    },
  }
  return { timers, platform }
}

test('every: a copy nobody asks for is refreshed once more, and then again by the next request', async () => {
  const { handler, n } = app({ revalidate: { every: 0.03 } }, {})
  const { timers, platform } = keepsTime()
  const tick = async () => {
    for (const run of timers.splice(0)) run()
    await Bun.sleep(5)
  }
  for (let i = 0; i < 20; i++) await handler(html(`/news?from=${i}`), platform)
  expect([n.page, timers.length]).toEqual([20, 20])
  await tick()
  expect([n.page, timers.length]).toEqual([40, 20])
  // One of them is asked for again.
  expect(state(await handler(html('/news?from=7'), platform))).toBe('HIT')
  await tick()
  expect([n.page, timers.length]).toEqual([41, 1])
  await tick()
  expect([n.page, timers.length]).toEqual([41, 0])
  await Bun.sleep(30)
  // A visitor gets the old copy, and the timer runs again.
  expect(state(await handler(html('/news?from=7'), platform))).toBe('STALE')
  await Bun.sleep(5)
  expect([n.page, timers.length]).toEqual([42, 1])
})

test('every: a host that keeps time refreshes a copy somebody asked for on its timer', async () => {
  const { handler, n } = app({ revalidate: { every: 0.03 } }, {})
  const { timers, platform } = keepsTime()
  expect(state(await handler(html('/news'), platform))).toBe('MISS')
  expect(timers.length).toBe(1)
  // The timer fires: a fresh copy renders with no request.
  timers.shift()?.()
  await Bun.sleep(10)
  expect(n.page).toBe(2)
  const hit = await handler(html('/news'), platform)
  expect(state(hit)).toBe('HIT')
  expect(await hit.text()).toContain('page 2')
  // And it is armed again for the next refresh.
  expect(timers.length).toBe(1)
  // Without a timer (a serverless host), nothing is armed: requests refresh it.
  const plain = app({ revalidate: { every: 60 } }, {})
  expect(state(await plain.handler(html('/news')))).toBe('MISS')
  expect(state(await plain.handler(html('/news')))).toBe('HIT')
})

test('a copy the build rendered (prerender with revalidate) starts the cache', async () => {
  const built: CacheEntry = {
    body: '<p>page built</p>',
    status: 200,
    headers: [['content-type', 'text/html; charset=utf-8']],
    time: Date.now(),
  }
  const { handler, n } = app({ revalidate: 60, prerender: true }, {}, {}, { '/news': built })
  const first = await handler(html('/news'))
  expect(state(first)).toBe('HIT')
  expect(await first.text()).toContain('page built')
  expect(n.page).toBe(0)
  // An old built copy is served stale while the refresh renders.
  const old = app({ revalidate: 1 }, {}, {}, { '/news': { ...built, time: Date.now() - 5000 } })
  expect(state(await old.handler(html('/news')))).toBe('STALE')
})

test('app.cache given a CacheStore itself is refused, naming cache.store', () => {
  const store = { get: () => undefined, set: () => {}, delete: () => {} }
  expect(() => createHandler({ routes: [], manifest, options: { cache: store as never } })).toThrow(
    'cache.store',
  )
})
