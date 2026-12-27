import { describe, expect, test } from 'bun:test'
import { signal } from '#core'
import type { PageModule, RouteDef } from '#router'
import { defineStore, useStore } from '#store'
import { CACHE_MAX_HOSTS, CACHE_WRITE_INTERVAL } from '../../src/config/defaults.ts'
import type { CacheEntry, CacheStore } from '../../src/server/cache.ts'
import { createHandler, memoryCache, revalidatePath } from '../../src/server/index.ts'
import { island, SSRNode } from '../../src/server/runtime.ts'

const manifest = { islands: {}, loader: '' }
const get = (path: string, method = 'GET'): Request =>
  new Request(`http://localhost${path}`, { method, headers: { accept: 'text/html' } })

function counterApp(
  page: Partial<PageModule> = {},
  dev = false,
  revalidate: { stale?: number | false } = {},
) {
  let renders = 0
  const routes: RouteDef[] = [
    {
      id: '/news',
      pattern: '/news',
      layouts: [],
      page: {
        revalidate: 0.05,
        loader: async () => {
          renders++
          await Bun.sleep(5)
          return renders
        },
        default: (p) => new SSRNode(`<p>render ${p.data as number}</p>`) as never,
        ...page,
      },
    },
  ]
  const handler = createHandler({ routes, manifest, options: { dev, revalidate } })
  return { handler, renders: () => renders }
}

const body = async (res: Response): Promise<string> =>
  (await res.text()).match(/<p>(.*?)<\/p>/)?.[1] ?? ''

describe('incremental regeneration', () => {
  test('MISS renders and stores; HIT serves the copy; STALE serves it and refreshes behind', async () => {
    const { handler, renders } = counterApp()
    const first = await handler(get('/news'))
    expect(first.headers.get('x-fyrqo-cache')).toBe('MISS')
    expect(first.headers.get('cache-control')).toBe(
      'public, max-age=0, s-maxage=0.05, stale-while-revalidate=86400',
    )
    expect(await body(first)).toBe('render 1')
    const hit = await handler(get('/news'))
    expect(hit.headers.get('x-fyrqo-cache')).toBe('HIT')
    expect(await body(hit)).toBe('render 1')
    await Bun.sleep(60)
    const stale = await handler(get('/news'))
    expect(stale.headers.get('x-fyrqo-cache')).toBe('STALE')
    expect(await body(stale)).toBe('render 1')
    await Bun.sleep(20) // the background render finishes
    const fresh = await handler(get('/news'))
    expect(fresh.headers.get('x-fyrqo-cache')).toBe('HIT')
    expect(await body(fresh)).toBe('render 2')
    expect(renders()).toBe(2)
  })

  test('a visitor gets the copy whatever their request says about who asks', async () => {
    const { handler, renders } = counterApp({ revalidate: 60 })
    const asked = (): Request =>
      new Request('http://localhost/news', {
        headers: { accept: 'text/html', 'x-fyrqo-prerender': '1' },
      })
    const states: (string | null)[] = []
    for (let i = 0; i < 3; i++) states.push((await handler(asked())).headers.get('x-fyrqo-cache'))
    expect(states).toEqual(['MISS', 'HIT', 'HIT'])
    expect(renders()).toBe(1)
    // The build asks through the platform, which only a host passes.
    const built = await handler(asked(), { prerender: true })
    expect(built.headers.get('x-fyrqo-cache')).toBeNull()
    expect(await body(built)).toBe('render 2')
  })

  test('stale: false renders past after for the request itself, and asks CDNs for no stale copy', async () => {
    const { handler, renders } = counterApp({}, false, { stale: false })
    const first = await handler(get('/news'))
    expect(first.headers.get('x-fyrqo-cache')).toBe('MISS')
    expect(first.headers.get('cache-control')).toBe('public, max-age=0, s-maxage=0.05')
    expect(await body(await handler(get('/news')))).toBe('render 1')
    await Bun.sleep(60)
    const next = await handler(get('/news'))
    expect(next.headers.get('x-fyrqo-cache')).toBe('MISS')
    expect(await body(next)).toBe('render 2')
    expect(renders()).toBe(2)
  })

  test('stale: false still renders once for requests that arrive together', async () => {
    const { handler, renders } = counterApp({}, false, { stale: false })
    await handler(get('/news'))
    await Bun.sleep(60)
    const bodies = await Promise.all(
      Array.from({ length: 5 }, async () => body(await handler(get('/news')))),
    )
    expect(bodies).toEqual(Array(5).fill('render 2'))
    expect(renders()).toBe(2)
  })

  test('a copy older than after + stale renders fresh, even in a store that keeps it', async () => {
    const { handler, renders } = counterApp({}, false, { stale: 0.05 })
    await handler(get('/news'))
    await Bun.sleep(120) // past 0.05 s fresh + 0.05 s stale
    const late = await handler(get('/news'))
    expect(late.headers.get('x-fyrqo-cache')).toBe('MISS')
    expect(await body(late)).toBe('render 2')
    expect(renders()).toBe(2)
  })

  test('many requests at once render the page once', async () => {
    const { handler, renders } = counterApp()
    const all = await Promise.all(Array.from({ length: 8 }, () => handler(get('/news'))))
    expect(renders()).toBe(1)
    expect(new Set(await Promise.all(all.map(body)))).toEqual(new Set(['render 1']))
  })

  test('query strings are separate pages; revalidatePath drops a path and its variants', async () => {
    const { handler, renders } = counterApp({ revalidate: 3600 })
    await handler(get('/news'))
    await handler(get('/news?page=2'))
    expect(renders()).toBe(2)
    expect((await handler(get('/news?page=2'))).headers.get('x-fyrqo-cache')).toBe('HIT')
    await revalidatePath('/news')
    expect((await handler(get('/news'))).headers.get('x-fyrqo-cache')).toBe('MISS')
    expect((await handler(get('/news?page=2'))).headers.get('x-fyrqo-cache')).toBe('MISS')
    expect(renders()).toBe(4)
  })

  test('personal (set-cookie) and failed pages are never shared', async () => {
    const cookie = counterApp({
      loader: (ctx) => {
        ctx.setHeader('set-cookie', 'seen=1')
        return 1
      },
    })
    const res = await cookie.handler(get('/news'))
    expect(res.headers.get('x-fyrqo-cache')).toBeNull()
    expect(res.headers.get('set-cookie')).toBe('seen=1')
    expect((await cookie.handler(get('/news'))).headers.get('x-fyrqo-cache')).toBeNull()

    const failing = counterApp({
      loader: () => {
        throw new Error('db down')
      },
    })
    const original = console.error
    console.error = () => {}
    const failed = await failing.handler(get('/news'))
    console.error = original
    expect(failed.status).toBe(500)
    expect(failed.headers.get('x-fyrqo-cache')).toBeNull()
  })

  test('HEAD gets headers only; dev mode never caches', async () => {
    const { handler } = counterApp()
    const head = await handler(get('/news', 'HEAD'))
    expect(head.headers.get('x-fyrqo-cache')).toBe('MISS')
    expect(await head.text()).toBe('')
    const dev = counterApp({}, true)
    await dev.handler(get('/news'))
    const again = await dev.handler(get('/news'))
    expect(again.headers.get('x-fyrqo-cache')).toBeNull()
    expect(dev.renders()).toBe(2)
  })

  test('the background render runs under the platform waitUntil (Cloudflare, Vercel, Netlify)', async () => {
    const { handler } = counterApp()
    await handler(get('/news'))
    await Bun.sleep(60)
    const tasks: Promise<unknown>[] = []
    await handler(get('/news'), { ctx: { waitUntil: (t: Promise<unknown>) => tasks.push(t) } })
    expect(tasks.length).toBe(1)
    await tasks[0]
  })
})

describe('a render that began before revalidatePath', () => {
  /** A catalog page: its loader reads the edition, then waits to be released. */
  function catalog(cache?: CacheStore) {
    let edition = 1
    const paused: (() => void)[] = []
    const routes: RouteDef[] = [
      {
        id: '/catalog',
        pattern: '/catalog',
        layouts: [],
        page: {
          revalidate: 300,
          loader: async () => {
            const read = edition
            await new Promise<void>((resume) => paused.push(resume))
            return read
          },
          default: (p) => new SSRNode(`<p>edition ${p.data as number}</p>`) as never,
        },
      },
    ]
    const handler = createHandler({
      routes,
      manifest,
      options: cache ? { cache: { store: cache } } : {},
    })
    return {
      /** Starts a request; resolves once its loader has read the edition (or it was answered). */
      async ask(path: string): Promise<{ response: Promise<Response>; loaders: number }> {
        const response = handler(get(path))
        await Bun.sleep(5)
        return { response, loaders: paused.length }
      },
      /** The publisher changes the catalog and waits for the invalidation to complete. */
      async publish(next: number): Promise<void> {
        edition = next
        await revalidatePath('/catalog')
      },
      release(): void {
        for (const resume of paused.splice(0)) resume()
      },
    }
  }
  const state = async (res: Response): Promise<[string | null, string]> => [
    res.headers.get('x-fyrqo-cache'),
    await body(res),
  ]

  for (const path of ['/catalog', '/catalog?page=2'])
    test(`does not put its result in the cache after it: ${path}`, async () => {
      const app = catalog()
      const early = await app.ask(path)
      expect(early.loaders).toBe(1)
      await app.publish(2)
      app.release()
      // Its own visitor asked before the publish: the page as it was read.
      expect(await state(await early.response)).toEqual(['MISS', 'edition 1'])
      // Nothing was stored: the next visitor gets the published edition, and that one is kept.
      const next = await app.ask(path)
      expect(next.loaders).toBe(1)
      app.release()
      expect(await state(await next.response)).toEqual(['MISS', 'edition 2'])
      expect(await state(await (await app.ask(path)).response)).toEqual(['HIT', 'edition 2'])
    })

  test('a store that writes late does not bring back what revalidatePath dropped meanwhile', async () => {
    const kept = new Map<string, CacheEntry>()
    const app = catalog({
      get: (key) => kept.get(key),
      // As a remote store may: the write lands after a delete that was sent later.
      set: async (key, entry) => {
        await Bun.sleep(20)
        kept.set(key, entry)
      },
      delete: (key) => void kept.delete(key),
      keys: () => kept.keys(),
    })
    const early = await app.ask('/catalog')
    app.release()
    await Bun.sleep(5) // rendered: the write is on its way
    await app.publish(2)
    expect(await state(await early.response)).toEqual(['MISS', 'edition 1'])
    expect([...kept.keys()]).toEqual([])
    const next = await app.ask('/catalog')
    app.release()
    expect(await state(await next.response)).toEqual(['MISS', 'edition 2'])
  })

  for (const visible of ['before', 'after'] as const)
    test(`an invalidated write answered late leaves the newer copy alone (visible ${visible} it is acknowledged)`, async () => {
      const kept = new Map<string, CacheEntry>()
      let acknowledge: () => void = () => {}
      let writes = 0
      const app = catalog({
        get: (key) => kept.get(key),
        // The first write is held: a remote store may show it at once and acknowledge it later, or show it late.
        set: async (key, entry) => {
          if (++writes > 1) return void kept.set(key, entry)
          if (visible === 'before') kept.set(key, entry)
          await new Promise<void>((resolve) => {
            acknowledge = resolve
          })
          if (visible === 'after') kept.set(key, entry)
        },
        delete: (key) => void kept.delete(key),
        keys: () => kept.keys(),
      })
      const early = await app.ask('/catalog')
      app.release()
      await Bun.sleep(5) // rendered: its write is held
      await app.publish(2)
      const next = await app.ask('/catalog')
      expect(next.loaders).toBe(1)
      app.release()
      await Bun.sleep(5)
      // The old write is acknowledged after the newer render was done.
      acknowledge()
      expect(await state(await early.response)).toEqual(['MISS', 'edition 1'])
      expect(await state(await next.response)).toEqual(['MISS', 'edition 2'])
      // Kept for its 300 seconds: the late acknowledgement deleted nothing of it.
      const again = await app.ask('/catalog')
      app.release() // for a render, if one started: none should
      expect(await state(await again.response)).toEqual(['HIT', 'edition 2'])
      // It reaches the store a second after the first write: a store may refuse two in one second.
      await Bun.sleep(CACHE_WRITE_INTERVAL + 50)
      expect([...kept.values()].map((e) => e.body.match(/edition \d/)?.[0])).toEqual(['edition 2'])
    })

  test('a request after it does not wait for that render: it starts its own', async () => {
    const app = catalog()
    const early = await app.ask('/catalog')
    await app.publish(2)
    // The first render is still on its way: this request must not be answered with what it read.
    const late = await app.ask('/catalog')
    expect(late.loaders).toBe(2)
    app.release()
    expect(await state(await early.response)).toEqual(['MISS', 'edition 1'])
    expect(await state(await late.response)).toEqual(['MISS', 'edition 2'])
    expect(await state(await (await app.ask('/catalog')).response)).toEqual(['HIT', 'edition 2'])
  })

  test('another path’s invalidation, or one that completed before the render began, leaves a render alone', async () => {
    const app = catalog()
    const first = await app.ask('/catalog')
    app.release()
    await first.response
    // Another path's invalidation leaves this page's render alone: it is stored.
    const other = await app.ask('/catalog?page=3')
    await revalidatePath('/elsewhere')
    app.release()
    await other.response
    expect(await state(await (await app.ask('/catalog?page=3')).response)).toEqual([
      'HIT',
      'edition 1',
    ])
    // After the invalidation completed, a render that ends is the newest: it is stored.
    await app.publish(2)
    const after = await app.ask('/catalog')
    app.release()
    expect(await state(await after.response)).toEqual(['MISS', 'edition 2'])
    expect(await state(await (await app.ask('/catalog')).response)).toEqual(['HIT', 'edition 2'])
  })
})

test('each host has its own cached copy, and revalidatePath clears them all', async () => {
  let renders = 0
  const routes: RouteDef[] = [
    {
      id: '/home',
      pattern: '/home',
      layouts: [],
      page: {
        revalidate: 3600,
        loader: (ctx) => {
          renders++
          return ctx.url.host
        },
        default: (p) => new SSRNode(`<p>${p.data as string}</p>`) as never,
      },
    },
  ]
  const handler = createHandler({ routes, manifest })
  const at = (host: string) =>
    handler(new Request(`http://${host}/home`, { headers: { accept: 'text/html' } }))
  expect(await body(await at('site.example'))).toBe('site.example')
  // A forged Host renders (and caches) separately: it can't replace the real site's page.
  expect(await body(await at('evil.example'))).toBe('evil.example')
  const real = await at('site.example')
  expect(real.headers.get('x-fyrqo-cache')).toBe('HIT')
  expect(await body(real)).toBe('site.example')
  await revalidatePath('/home')
  expect((await at('site.example')).headers.get('x-fyrqo-cache')).toBe('MISS')
  expect((await at('evil.example')).headers.get('x-fyrqo-cache')).toBe('MISS')
  expect(renders).toBe(4)
})

test('revalidatePath finds a page however its address is written', async () => {
  const page: PageModule = {
    revalidate: 3600,
    default: () => new SSRNode('<p>page</p>') as never,
  }
  const kept = new Map<string, CacheEntry>()
  const store: CacheStore = {
    get: (key) => kept.get(key),
    set: (key, entry) => void kept.set(key, entry),
    delete: (key) => void kept.delete(key),
  }
  for (const own of [{}, { cache: { store } }]) {
    const handler = createHandler({
      routes: ['/caf%C3%A9', '/news/[slug]'].map((path) => ({
        id: path,
        pattern: path,
        layouts: [],
        page,
      })),
      manifest,
      options: { trailingSlash: 'always', ...own },
    })
    const state = async (path: string) => {
      const response = await handler(get(path))
      await response.text()
      return response.headers.get('x-fyrqo-cache')
    }
    for (const [asked, written] of [
      ['/caf%C3%A9/', ['/café', '/café/', '/caf%c3%a9']],
      ['/news/a%20b%2Fc/', ['/news/a b%2Fc', '/news/a%20b%2fc/']],
      ['/news/a/?page=2', ['/news/a/?page=2']],
    ] as const)
      for (const path of written) {
        await state(asked)
        expect([path, await state(asked)]).toEqual([path, 'HIT'])
        await revalidatePath(path)
        expect([path, await state(asked)]).toEqual([path, 'MISS'])
      }
  }
})

test('the hosts revalidatePath remembers are bounded, and the latest still revalidate', async () => {
  // A store without keys(): revalidatePath reaches it only through the hosts it remembers.
  const map = new Map<string, CacheEntry>()
  const cache: CacheStore = {
    get: (k) => map.get(k),
    set: (k, e) => void map.set(k, e),
    delete: (k) => void map.delete(k),
  }
  const routes: RouteDef[] = [
    {
      id: '/home',
      pattern: '/home',
      layouts: [],
      page: { revalidate: 3600, default: () => new SSRNode('<p>home</p>') as never },
    },
  ]
  const handler = createHandler({ routes, manifest, options: { cache: { store: cache } } })
  const at = (host: string) =>
    handler(new Request(`http://${host}/home`, { headers: { accept: 'text/html' } }))
  for (let i = 0; i < CACHE_MAX_HOSTS + 50; i++) await at(`h${i}.example`)
  const last = `h${CACHE_MAX_HOSTS + 49}.example`
  expect((await at(last)).headers.get('x-fyrqo-cache')).toBe('HIT')
  await revalidatePath('/home')
  expect((await at(last)).headers.get('x-fyrqo-cache')).toBe('MISS')
})

test('`cache.maxHosts` sets how many hosts revalidatePath remembers', async () => {
  const map = new Map<string, CacheEntry>()
  const cache: CacheStore = {
    get: (k) => map.get(k),
    set: (k, e) => void map.set(k, e),
    delete: (k) => void map.delete(k),
  }
  const routes: RouteDef[] = [
    {
      id: '/few',
      pattern: '/few',
      layouts: [],
      page: { revalidate: 3600, default: () => new SSRNode('<p>few</p>') as never },
    },
  ]
  const handler = createHandler({
    routes,
    manifest,
    options: { cache: { store: cache, maxHosts: 2 } },
  })
  const at = async (host: string) =>
    (
      await handler(new Request(`http://${host}/few`, { headers: { accept: 'text/html' } }))
    ).headers.get('x-fyrqo-cache')
  for (const host of ['a.example', 'b.example', 'c.example']) expect(await at(host)).toBe('MISS')
  await revalidatePath('/few')
  // The two latest hosts are remembered: their pages are dropped. The first one's waits for `revalidate`.
  expect(await at('a.example')).toBe('HIT')
  expect(await at('c.example')).toBe('MISS')
  expect(await at('b.example')).toBe('MISS')
})

test('ISR never shares a page marked private or no-store', async () => {
  let renders = 0
  const routes: RouteDef[] = [
    {
      id: '/me',
      pattern: '/me',
      layouts: [],
      page: {
        revalidate: 60,
        // A loader marks its render private (a per-visitor page under `revalidate`).
        loader: (ctx) => {
          ctx.setHeader('cache-control', 'Private, max-age=0')
          return ++renders
        },
        default: (p) => new SSRNode(`<p>${String(p.data)}</p>`) as never,
      },
    },
    {
      id: '/fixed',
      pattern: '/fixed',
      layouts: [],
      page: {
        revalidate: 60,
        cache: 'no-store',
        default: () => new SSRNode('<p>fixed</p>') as never,
      },
    },
  ]
  const handler = createHandler({ routes, manifest })
  const at = (path: string) =>
    handler(new Request(`http://site.example${path}`, { headers: { accept: 'text/html' } }))
  const first = await at('/me')
  const second = await at('/me')
  expect(first.headers.get('x-fyrqo-cache')).toBeNull()
  expect(second.headers.get('x-fyrqo-cache')).toBeNull()
  expect(second.headers.get('cache-control')).toBe('Private, max-age=0')
  expect(await body(first)).not.toBe(await body(second))
  const fixed = await at('/fixed')
  expect(fixed.headers.get('x-fyrqo-cache')).toBeNull()
  expect(fixed.headers.get('cache-control')).toBe('no-store')
})

test('memoryCache drops the least recently used page past its limit', () => {
  const store = memoryCache(2)
  const entry = (body: string) => ({ body, status: 200, headers: [], time: 0 })
  store.set('/a', entry('a'))
  store.set('/b', entry('b'))
  store.get('/a') // used: now newer than /b
  store.set('/c', entry('c'))
  expect(store.get('/b')).toBeUndefined()
  const keys = store.keys?.() as Iterable<string>
  expect([...keys]).toEqual(['/a', '/c'])
})

test('cache.store cloudflare-kv: pages in Workers KV, shared between handlers, with a TTL', async () => {
  const map = new Map<string, string>()
  const ttls: Record<string, number | undefined> = {}
  const ISR = {
    get: async (k: string) => map.get(k) ?? null,
    put: async (k: string, v: string, o?: { expirationTtl?: number }) => {
      map.set(k, v)
      ttls[k] = o?.expirationTtl
    },
    delete: async (k: string) => void map.delete(k),
    list: async ({ prefix = '' }: { prefix?: string }) => ({
      keys: [...map.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })),
      list_complete: true,
    }),
  }
  let renders = 0
  const routes: RouteDef[] = [
    {
      id: '/kv',
      pattern: '/kv',
      layouts: [],
      page: {
        revalidate: 120,
        loader: () => ++renders,
        default: (p) => new SSRNode(`<p>${p.data as number}</p>`) as never,
      },
    },
  ]
  const options = { cache: { store: { driver: 'cloudflare-kv' as const, binding: 'ISR' } } }
  // Two handlers: two isolates of the same Worker.
  const a = createHandler({ routes, manifest, options })
  const b = createHandler({ routes, manifest, options })
  const platform = { env: { ISR } }
  const first = await a(get('/kv'), platform)
  expect(first.headers.get('x-fyrqo-cache')).toBe('MISS')
  expect(ttls).toEqual({ 'cache:localhost/kv': 120 + 86_400 })
  const other = await b(get('/kv'), platform)
  expect(other.headers.get('x-fyrqo-cache')).toBe('HIT')
  expect(await body(other)).toBe('1')
  // revalidatePath reaches the KV keys (query variants too, through keys()).
  await b(get('/kv?page=2'), platform)
  await revalidatePath('/kv')
  expect([...map.keys()]).toEqual([])

  // `cache.store.prefix`: another app in the same namespace keeps its pages under its own prefix.
  const shop = createHandler({
    routes,
    manifest,
    options: { cache: { store: { driver: 'cloudflare-kv', binding: 'ISR', prefix: 'shop:' } } },
  })
  expect((await shop(get('/kv'), platform)).headers.get('x-fyrqo-cache')).toBe('MISS')
  expect((await a(get('/kv'), platform)).headers.get('x-fyrqo-cache')).toBe('MISS')
  // KV takes one write per second to a key: this copy's second one waits for that.
  await Bun.sleep(CACHE_WRITE_INTERVAL + 50)
  expect([...map.keys()].sort()).toEqual(['cache:localhost/kv', 'shop:localhost/kv'])
  expect((await shop(get('/kv'), platform)).headers.get('x-fyrqo-cache')).toBe('HIT')
  expect(() =>
    createHandler({ routes, manifest, options: { cache: { store: { driver: 'd1' } } } }),
  ).toThrow('cache.store: unsupported driver "d1"')
})

/** A page under `revalidate` that shows who the hooks say is asking, behind hooks that read a session cookie. */
function sessionApp(optOut: 'cache-control' | 'set-cookie' | 'after' | null) {
  let renders = 0
  const routes: RouteDef[] = [
    {
      id: '/account',
      pattern: '/account',
      layouts: [],
      page: {
        revalidate: 60,
        loader: (ctx) => {
          renders++
          const who = (ctx.locals as { user?: string }).user ?? 'nobody'
          return `${who} cookie:${ctx.request.headers.get('cookie') ?? 'none'}`
        },
        default: (p) => new SSRNode(`<p>${String(p.data)}</p>`) as never,
      },
    },
  ]
  const handler = createHandler({
    routes,
    manifest,
    hooks: {
      handle: async ({ ctx, resolve }) => {
        const user = /user=(\w+)/.exec(ctx.request.headers.get('cookie') ?? '')?.[1]
        if (user) {
          ;(ctx.locals as { user?: string }).user = user
          if (optOut === 'cache-control') ctx.setHeader('cache-control', 'private, no-store')
          if (optOut === 'set-cookie') ctx.setHeader('set-cookie', `user=${user}; Max-Age=60`)
        }
        const response = await resolve(ctx)
        if (user && optOut === 'after') response.headers.set('cache-control', 'private')
        return response
      },
    },
  })
  const as = (user?: string): Promise<Response> =>
    handler(
      new Request('http://localhost/account', {
        headers: { accept: 'text/html', ...(user ? { cookie: `user=${user}` } : {}) },
      }),
    )
  return { as, renders: () => renders }
}

describe('what a cached page is rendered from', () => {
  test('the render that is stored has no cookie and none of the hooks’ locals', async () => {
    const { as } = sessionApp(null)
    // Ada misses the cache: the copy made for everyone must not be her page.
    const ada = await as('ada')
    expect(ada.headers.get('x-fyrqo-cache')).toBe('MISS')
    expect(await body(ada)).toBe('nobody cookie:none')
    const bea = await as('bea')
    expect(bea.headers.get('x-fyrqo-cache')).toBe('HIT')
    expect(await body(bea)).toBe('nobody cookie:none')
  })

  test('a copy refreshed behind a visitor is not their page either', async () => {
    let renders = 0
    const routes: RouteDef[] = [
      {
        id: '/account',
        pattern: '/account',
        layouts: [],
        page: {
          revalidate: 0.05,
          loader: (ctx) => `${++renders} ${(ctx.locals as { user?: string }).user ?? 'nobody'}`,
          default: (p) => new SSRNode(`<p>${String(p.data)}</p>`) as never,
        },
      },
    ]
    const handler = createHandler({
      routes,
      manifest,
      hooks: {
        handle: ({ ctx, resolve }) => {
          ;(ctx.locals as { user?: string }).user = 'ada'
          return resolve(ctx)
        },
      },
    })
    expect(await body(await handler(get('/account')))).toBe('1 nobody')
    await Bun.sleep(60)
    expect((await handler(get('/account'))).headers.get('x-fyrqo-cache')).toBe('STALE')
    await Bun.sleep(20)
    expect(await body(await handler(get('/account')))).toBe('2 nobody')
  })
})

test('a page for everybody that carries a session cookie is its visitor’s alone', async () => {
  const page = { default: () => new SSRNode('<p>For everybody</p>') as never }
  const handler = createHandler({
    manifest,
    routes: Object.entries({
      '/news': { ...page, revalidate: 60 },
      '/plans': { ...page, cache: 'public, max-age=300' },
    }).map(([path, page]) => ({ id: path, pattern: path, layouts: [], page })),
    hooks: {
      handle: ({ ctx, resolve }) => {
        if (ctx.url.search) ctx.session.set('visits', 1)
        return resolve(ctx)
      },
    },
    options: { session: { cookie: 'sid', secretEnv: 'KEY' } },
  })
  for (const path of ['/news', '/plans']) {
    const said = async (address: string) => {
      const { headers } = await handler(get(address), { env: { KEY: 'k'.repeat(32) } })
      return [headers.has('set-cookie'), headers.get('cache-control')?.split(',')[0]]
    }
    expect(await said(path)).toEqual([false, 'public'])
    expect(await said(`${path}?visit`)).toEqual([true, 'private'])
  }
})

test('a store that the hooks filled for their visitor is in no cached page, nor in the state it hands over', async () => {
  const user = defineStore('visitor', () => ({ name: signal('guest') }))
  const View = () => new SSRNode(`<p>Hello ${useStore(user).name.value}</p>`)
  const handler = createHandler({
    manifest: { islands: { 'src/view.tsx': '/_fyrqo/view.js' }, loader: '' },
    routes: [
      {
        id: '/news',
        pattern: '/news',
        layouts: [],
        page: { revalidate: 60, default: island('src/view.tsx', 'View', View) as never },
      },
    ],
    hooks: {
      handle: ({ ctx, resolve }) => {
        useStore(user).name.value = ctx.request.headers.get('x-user') ?? 'guest'
        return resolve(ctx)
      },
    },
  })
  for (const [who, state] of [
    ['ada', 'MISS'],
    ['bea', 'HIT'],
  ] as const) {
    const request = new Request('http://localhost/news', { headers: { 'x-user': who } })
    const res = await handler(request)
    expect(res.headers.get('x-fyrqo-cache')).toBe(state)
    const html = await res.text()
    expect(html).toContain('Hello guest')
    expect(html).not.toMatch(/ada|bea/)
  }
})

describe('hooks decide before the lookup whether a request is served from the shared cache', () => {
  for (const header of ['cache-control', 'set-cookie'] as const)
    test(`${header} set before resolve: that request gets its own render, with or without a cached copy`, async () => {
      const { as, renders } = sessionApp(header)
      // No copy yet: a request the hooks took out does not make one.
      const early = await as('ada')
      expect(early.headers.get('x-fyrqo-cache')).toBeNull()
      expect(await body(early)).toBe('ada cookie:user=ada')
      const miss = await as()
      expect(miss.headers.get('x-fyrqo-cache')).toBe('MISS')
      expect(await body(miss)).toBe('nobody cookie:none')
      // A copy exists: the request the hooks took out is not answered from it, and keeps the hooks' header.
      const own = await as('ada')
      expect(own.headers.get('x-fyrqo-cache')).toBeNull()
      expect(await body(own)).toBe('ada cookie:user=ada')
      if (header === 'cache-control')
        expect(own.headers.get('cache-control')).toBe('private, no-store')
      else expect(own.headers.get('set-cookie')).toBe('user=ada; Max-Age=60')
      // And it left the shared copy as it was.
      const hit = await as()
      expect(hit.headers.get('x-fyrqo-cache')).toBe('HIT')
      expect(await body(hit)).toBe('nobody cookie:none')
      expect(renders()).toBe(3)
    })

  test('a header set after resolve is too late to choose: the shared copy was already read', async () => {
    const { as } = sessionApp('after')
    expect((await as()).headers.get('x-fyrqo-cache')).toBe('MISS')
    const late = await as('ada')
    expect(late.headers.get('x-fyrqo-cache')).toBe('HIT')
    expect(await body(late)).toBe('nobody cookie:none')
    // The hook still decides what caches in front of the app may do with this answer.
    expect(late.headers.get('cache-control')).toBe('private')
  })
})

test('a shared render cannot see identity fields attached by hooks or a client TLS peer', async () => {
  const seen: unknown[] = []
  const h = createHandler({
    manifest,
    hooks: {
      handle: ({ ctx, resolve }) => {
        Object.assign(ctx, { viewer: 'visitor' })
        return resolve(ctx)
      },
    },
    routes: [
      {
        id: 'profile',
        pattern: '/profile',
        layouts: [],
        endpoint: {
          revalidate: 60,
          GET: (ctx) => {
            seen.push(
              Reflect.get(ctx, 'viewer'),
              ctx.tls.peer,
              Reflect.get(ctx.platform, 'requestId'),
            )
            return Response.json(1)
          },
        },
      },
    ],
  })
  const res = await h(get('/profile'), {
    requestId: 'first',
    tls: { peer: { subject: 'a', issuer: 'b', fingerprint256: 'c', notAfter: 'x' } },
  })
  expect(res.status).toBe(200)
  expect(seen).toEqual([undefined, undefined, undefined])
})

test('a private loader is not probed again on every request', async () => {
  let runs = 0
  const h = counterApp({
    loader: (ctx) => {
      ctx.setHeader('cache-control', 'private')
      return ++runs
    },
  })
  for (let i = 0; i < 3; i++) await h.handler(get('/news'))
  expect(runs).toBe(4)
  await revalidatePath('/news')
  await h.handler(get('/news'))
  expect(runs).toBe(6)
})
