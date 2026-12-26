import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test'
import type { PageModule, RouteDef } from '#router'
import {
  CACHE_READ_TIMEOUT,
  CACHE_UNSHARED_TIME,
  CACHE_WRITE_INTERVAL,
  CACHE_WRITE_TIMEOUT,
} from '../../src/config/defaults.ts'
import type { CacheEntry, CacheStore } from '../../src/server/cache.ts'
import {
  createHandler,
  error,
  memoryCache,
  notFound,
  redirect,
  revalidatePath,
} from '../../src/server/index.ts'
import { SSRNode } from '../../src/server/runtime.ts'

/** A cache is a help, never a condition: whatever its store does, the visitor gets the page. */

const manifest = { islands: {}, loader: '' }
/** What a store that hangs still owes. A test ends it, or its time limit is reported in the middle of a later test. */
const owed: (() => void)[] = []
const never = (): Promise<undefined> =>
  new Promise((done) => {
    owed.push(() => done(undefined))
  })
const state = (r: Response) => r.headers.get('x-fyrqo-cache')
const text = async (r: Response): Promise<string> =>
  (await r.text()).match(/<p>(.*?)<\/p>/)?.[1] ?? ''

/** A remote store in memory, whose answers a test may replace; it keeps the time of each write. */
function remote(broken: Partial<CacheStore> = {}) {
  const kept = new Map<string, CacheEntry>()
  const writes: { key: string; body: string; at: number }[] = []
  const store: CacheStore = {
    get: async (key) => kept.get(key),
    set: async (key, entry) => {
      writes.push({ key, body: entry.body.match(/<p>(.*?)<\/p>/)?.[1] ?? '', at: Date.now() })
      kept.set(key, entry)
    },
    delete: async (key) => void kept.delete(key),
    keys: async () => kept.keys(),
    ...broken,
  }
  return { store, kept, writes }
}

/** `/news`, cached in `store`: a page that shows how often it was rendered. */
function news(
  store: CacheStore | undefined,
  page: Partial<PageModule> = {},
  seed?: Record<string, CacheEntry>,
  maxEntries?: number,
) {
  let renders = 0
  const errors: { error: unknown; where: string; status: number }[] = []
  const routes: RouteDef[] = [
    {
      id: '/news',
      pattern: '/news',
      layouts: [],
      page: {
        revalidate: 60,
        loader: () => ++renders,
        default: (p) => new SSRNode(`<p>render ${p.data as number}</p>`) as never,
        ...page,
      },
    },
  ]
  const handler = createHandler({
    routes,
    manifest,
    options: store ? { cache: { store, ...(maxEntries ? { maxEntries } : {}) } } : {},
    ...(seed ? { seed } : {}),
    hooks: {
      handleError: ({ error, where, status }) => void errors.push({ error, where, status }),
    },
  })
  const tasks: Promise<unknown>[] = []
  const platform = { ctx: { waitUntil: (t: Promise<unknown>) => void tasks.push(t) } }
  return {
    errors,
    tasks,
    renders: () => renders,
    get: (path = '/news', host: unknown = platform, headers: Record<string, string> = {}) =>
      handler(
        new Request(`http://localhost${path}`, { headers: { accept: 'text/html', ...headers } }),
        host,
      ),
    /** What the host kept alive after the answers. */
    settled: async () => {
      for (let n = 0; n < tasks.length; n++) await tasks[n]
    },
  }
}

let logged: ReturnType<typeof spyOn>
beforeEach(() => {
  logged = spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  for (const end of owed.splice(0)) end()
  await Bun.sleep(0)
  logged.mockRestore()
  setSystemTime()
})

describe('a store that fails on read', () => {
  const failures: [string, CacheStore['get']][] = [
    ['rejects', () => Promise.reject(new Error('ECONNREFUSED'))],
    [
      'throws',
      () => {
        throw new Error('not connected')
      },
    ],
    // What `JSON.parse` of a copy cut short does in a store's own `get`.
    ['cannot read the copy', async () => JSON.parse('{"body":')],
  ]
  for (const [how, get] of failures)
    test(`${how}: the page is rendered, and the error reported once`, async () => {
      const app = news(remote({ get }).store)
      for (const n of [1, 2, 3]) {
        const res = await app.get(`/news?page=${n}`)
        expect(res.status).toBe(200)
        expect(await text(res)).toBe(`render ${n}`)
        await app.settled()
      }
      expect(app.errors.map((e) => [e.where, e.status])).toEqual([['regenerate', 200]])
      expect(logged).toHaveBeenCalledTimes(1)
    })

  test('hangs: the page is rendered after a short wait', async () => {
    const app = news(remote({ get: () => never() }).store)
    const since = performance.now()
    const res = await app.get()
    expect(res.status).toBe(200)
    expect(await text(res)).toBe('render 1')
    expect(performance.now() - since).toBeGreaterThanOrEqual(CACHE_READ_TIMEOUT - 5)
    expect(performance.now() - since).toBeLessThan(CACHE_READ_TIMEOUT + 500)
    expect(String(app.errors[0]?.error)).toContain(`${CACHE_READ_TIMEOUT} ms`)
  })

  test('a second outage is reported again', async () => {
    let down = true
    const { store, kept } = remote()
    const app = news({
      ...store,
      get: async (key) => {
        if (down) throw new Error('ECONNREFUSED')
        return kept.get(key)
      },
    })
    await app.get('/news?page=1')
    await app.get('/news?page=2')
    await app.settled()
    expect(app.errors.length).toBe(1)
    down = false
    expect(state(await app.get('/news?page=1'))).toBe('HIT')
    down = true
    await app.get('/news?page=1')
    expect(app.errors.length).toBe(2)
  })
})

describe('a store that fails on write', () => {
  const failures: [string, CacheStore['set']][] = [
    ['rejects', () => Promise.reject(new Error('READONLY'))],
    [
      'throws',
      () => {
        throw new Error('out of memory')
      },
    ],
  ]
  for (const [how, set] of failures)
    test(`${how}: every visitor gets the page, and the error is reported once`, async () => {
      const app = news(remote({ set }).store)
      const together = await Promise.all([app.get(), app.get(), app.get()])
      expect(together.map((r) => r.status)).toEqual([200, 200, 200])
      await app.settled()
      expect((await app.get()).status).toBe(200)
      await app.settled()
      expect(app.errors.map((e) => [e.where, e.status])).toEqual([['regenerate', 200]])
      expect(logged).toHaveBeenCalledTimes(1)
    })

  test('hangs: nobody waits for it, and this instance answers from the copy it made', async () => {
    const app = news(remote({ set: () => never() }).store)
    const since = performance.now()
    expect(await text(await app.get())).toBe('render 1')
    const next = await app.get()
    expect(performance.now() - since).toBeLessThan(500)
    expect([state(next), await text(next)]).toEqual(['HIT', 'render 1'])
    expect(app.renders()).toBe(1)
  })
})

describe('a render goes on when the `timeout` of its route answers its request', () => {
  // Workers end a request once it is answered and its `waitUntil` tasks are done: what it waits for never arrives then.
  // On Bun, Node and Deno it does, also where the app has no `waitUntil` to hand a task to.
  const hosts: [string, { ends: boolean; platform?: unknown }][] = [
    ['a host that ends requests', { ends: true }],
    ['a host without `waitUntil`', { ends: false, platform: {} }],
  ]
  /** `/news` after its first request got the 504: the loader still waits for what `arrives`. */
  async function answeredEarly({ ends, platform }: (typeof hosts)[number][1]) {
    const reads: ((what: string | Error) => void)[] = []
    const app = news(undefined, {
      rules: { timeout: 20 },
      loader: () =>
        new Promise<string>((done, fail) => {
          reads.push((what) => (typeof what === 'string' ? done(what) : fail(what)))
        }),
      default: (p) => new SSRNode(`<p>${p.data as string}</p>`) as never,
    })
    const get = () => app.get('/news', platform)
    expect((await get()).status).toBe(504)
    const arrives = async (what: string | Error): Promise<void> => {
      if (ends && app.tasks.length === 0) return
      reads.at(-1)?.(what)
      await app.settled()
      await Bun.sleep(0)
    }
    return { errors: app.errors, get, arrives, renders: () => reads.length }
  }

  for (const [host, how] of hosts) {
    test(`${host}: the next visitor gets the page it made`, async () => {
      const app = await answeredEarly(how)
      await app.arrives('made late')
      const next = await app.get()
      expect([next.status, state(next), await text(next)]).toEqual([200, 'HIT', 'made late'])
      expect([app.renders(), app.errors.length]).toEqual([1, 0])
    })

    test(`${host}: when it fails, that is reported once, and the next visitor gets a new one`, async () => {
      const app = await answeredEarly(how)
      await app.arrives(new Error('no database'))
      expect(app.errors.map((e) => `${e.where} ${e.status} ${e.error}`)).toEqual([
        'request 500 Error: no database',
      ])
      expect(logged).toHaveBeenCalledTimes(1)
      const next = app.get()
      await Bun.sleep(0)
      await app.arrives('made anew')
      expect([state(await next), app.renders()]).toEqual(['MISS', 2])
    })
  }
})

describe('writing goes on behind the answer', () => {
  test('the host keeps the write alive, and a visitor meanwhile gets the copy', async () => {
    const { store, kept } = remote()
    const app = news({
      ...store,
      set: async (key, entry) => {
        await Bun.sleep(50)
        kept.set(key, entry)
      },
    })
    expect(state(await app.get())).toBe('MISS')
    expect(kept.size).toBe(0)
    const meanwhile = await app.get()
    expect([state(meanwhile), await text(meanwhile)]).toEqual(['HIT', 'render 1'])
    // The render and the write.
    expect(app.tasks.length).toBe(2)
    await app.settled()
    expect(kept.size).toBe(1)
    expect(state(await app.get())).toBe('HIT')
    expect(app.renders()).toBe(1)
  })

  test('visitors who asked before the copy was there get it too, whatever the store answers them', async () => {
    const answer: ((entry?: CacheEntry) => void)[] = []
    const { store, writes } = remote({ get: () => new Promise((done) => answer.push(done)) })
    const written = Promise.withResolvers<void>()
    const app = news({
      ...store,
      set: async (key, entry) => {
        await store.set(key, entry)
        await written.promise
      },
    })
    const asked = [app.get(), app.get(), app.get()]
    await Bun.sleep(0)
    const old = { body: '<p>old</p>', status: 200, headers: [], time: Date.now() - 90_000 }
    const seen: unknown[] = []
    for (const [i, found] of [undefined, undefined, old].entries()) {
      answer[i]?.(found)
      const res = await asked[i]
      seen.push(res && [state(res), await text(res)])
    }
    expect(seen).toEqual([
      ['MISS', 'render 1'],
      ['HIT', 'render 1'],
      ['HIT', 'render 1'],
    ])
    written.resolve()
    await app.settled()
    expect([app.renders(), writes.map((w) => w.body)]).toEqual([1, ['render 1']])
  })

  test('a host that ended the work before the write was done: the store decides again', async () => {
    const { store, kept } = remote()
    // As on Workers, where what a request waits for ends with it: no answer, no error, no timer.
    const app = news({ ...store, set: () => never() })
    await app.get()
    expect(await text(await app.get())).toBe('render 1')
    setSystemTime(Date.now() + 2 * CACHE_WRITE_TIMEOUT + CACHE_WRITE_INTERVAL + 1)
    const headers: [string, string][] = [['content-type', 'text/html']]
    const newer = { body: '<p>by another server</p>', status: 200, headers, time: Date.now() }
    kept.set('localhost/news', newer)
    expect(await text(await app.get())).toBe('by another server')
  })

  test('copies whose host ended the work leave room for the next ones', async () => {
    const { store, writes } = remote()
    let ends = true
    const set: CacheStore['set'] = (key, entry) => (ends ? never() : store.set(key, entry))
    const app = news({ ...store, set }, {}, undefined, 1)
    for (const n of [1, 2, 3]) await app.get(`/news?page=${n}`)
    // Three renders and two writes. More than it may keep wait for the store: the third is not one of them.
    expect(app.tasks.length).toBe(5)
    ends = false
    setSystemTime(Date.now() + 2 * CACHE_WRITE_TIMEOUT + CACHE_WRITE_INTERVAL + 1)
    await app.get('/news?page=4')
    await app.tasks.at(-1)
    expect(writes.map((w) => w.body)).toEqual(['render 4'])
  })

  test('what revalidatePath drops meanwhile is not served, and does not stay in the store', async () => {
    const { store, kept } = remote()
    const app = news({
      ...store,
      set: async (key, entry) => {
        kept.set(key, entry)
        await Bun.sleep(30)
        kept.set(key, entry)
      },
    })
    await app.get()
    await revalidatePath('/news')
    await app.settled()
    expect([...kept.keys()]).toEqual([])
    const next = await app.get()
    expect([state(next), await text(next)]).toEqual(['MISS', 'render 2'])
  })
})

test('a refresh behind the old copy that fails is reported once, and the copy stays', async () => {
  const { store, kept } = remote()
  const headers: [string, string][] = [['content-type', 'text/html']]
  const old = { body: '<p>old</p>', status: 200, headers, time: Date.now() - 120_000 }
  kept.set('localhost/news', old)
  const app = news(store, {
    loader: async () => {
      await Bun.sleep(20)
      throw new Error('no database')
    },
  })
  for (const n of [1, 2]) {
    const together = await Promise.all([app.get(), app.get(), app.get()])
    for (const res of together) expect([state(res), await text(res)]).toEqual(['STALE', 'old'])
    await app.settled()
    expect(app.errors.map((e) => [e.where, e.status])).toEqual(
      Array.from({ length: n }, () => ['regenerate', 200]),
    )
  }
})

test('the log names the page whose refresh failed, without the query', async () => {
  const { store, kept } = remote()
  const headers: [string, string][] = [['content-type', 'text/html']]
  const old = { body: '<p>old</p>', status: 200, headers, time: Date.now() - 120_000 }
  kept.set('localhost/news?key=s3cret', old)
  const app = news(store, {
    loader: () => {
      throw new Error('no database')
    },
  })
  expect(await text(await app.get('/news?key=s3cret'))).toBe('old')
  await app.settled()
  const said = logged.mock.calls.flat().join(' ')
  expect(said).toContain('regenerating localhost/news failed')
  expect(said).not.toContain('s3cret')
})

describe('a refresh behind the old copy that finds the page gone', () => {
  const old = (): CacheEntry => ({
    body: '<p>old</p>',
    status: 200,
    headers: [['content-type', 'text/html']],
    time: Date.now() - 120_000,
  })
  const gone: [string, () => unknown, number][] = [
    ['not found', () => Promise.reject(notFound()), 404],
    ['gone, returned', () => error(410), 410],
    ['moved', () => redirect('/archive'), 303],
  ]
  for (const [how, loader, status] of gone)
    for (const where of ['memory', 'a store', 'the build'])
      test(`${how}: the copy in ${where} ends, and nothing is reported`, async () => {
        const { store, kept } = remote()
        const own = where === 'a store' ? store : where === 'memory' ? memoryCache() : undefined
        await own?.set('localhost/news', old())
        const app = news(own, { loader }, where === 'the build' ? { '/news': old() } : undefined)
        const stale = await app.get()
        expect([state(stale), await text(stale)]).toEqual(['STALE', 'old'])
        await app.settled()
        expect((await app.get()).status).toBe(status)
        expect(kept.size).toBe(0)
        expect(app.errors).toEqual([])
      })

  test('a server error is a failure: the copy stays', async () => {
    const app = news(undefined, { loader: () => error(503) }, { '/news': old() })
    for (const _ of [1, 2]) {
      expect(await text(await app.get())).toBe('old')
      await app.settled()
    }
    expect(app.errors.length).toBe(2)
  })

  test('a page that never had a copy costs the store no delete', async () => {
    let deletes = 0
    const { store } = remote({ delete: async () => void deletes++ })
    const app = news(store, { loader: () => notFound() })
    expect((await app.get()).status).toBe(404)
    await app.settled()
    expect(deletes).toBe(0)
  })
})

describe('an answer that could not be shared', () => {
  /** `/news`, whose loader finds no data the first `times` times, and says that nobody keeps such an answer. */
  const without = (times: number, revalidate: PageModule['revalidate']) => {
    let runs = 0
    return news(undefined, {
      revalidate: revalidate as never,
      loader: (ctx) => {
        if (++runs > times) return runs
        ctx.setHeader('cache-control', 'no-store')
        return 0
      },
    })
  }
  const TAGGED = { tags: ['news'] }

  test('the first good answer brings the cache back', async () => {
    for (const revalidate of [3600, TAGGED]) {
      // The shared render and the first visitor's own find nothing.
      const app = without(2, revalidate)
      const states: unknown[] = []
      for (let n = 0; n < 5; n++) states.push(state(await app.get()))
      expect(states).toEqual([null, null, 'MISS', 'HIT', 'HIT'])
    }
  })

  test('is tried again after a few seconds, however long a copy is fresh', async () => {
    const app = without(4, TAGGED)
    const states: unknown[] = [state(await app.get()), state(await app.get())]
    setSystemTime(Date.now() + CACHE_UNSHARED_TIME)
    for (let n = 0; n < 3; n++) states.push(state(await app.get()))
    // The fourth run is the second try, and its visitor's own render already finds something.
    expect(states).toEqual([null, null, null, 'MISS', 'HIT'])
  })
})

test('a page that greets a new visitor with a cookie is not rendered twice for every other one', async () => {
  let runs = 0
  const app = news(undefined, {
    revalidate: 3600,
    loader: (ctx) => {
      runs++
      if (!ctx.request.headers.has('cookie')) ctx.setHeader('set-cookie', 'known=1')
    },
  })
  for (let n = 0; n < 10; n++) await app.get('/news', undefined, { cookie: 'known=1' })
  // The render for everybody was tried twice.
  expect(runs).toBe(12)
})

describe('at most one write per key and second', () => {
  test('a second copy waits for its second, and only the newest is written', async () => {
    const { store, writes, kept } = remote()
    const app = news(store)
    for (const n of [1, 2, 3]) {
      const res = await app.get()
      expect([state(res), await text(res)]).toEqual(['MISS', `render ${n}`])
      // A visitor in between gets the newest copy, written or not.
      expect(await text(await app.get())).toBe(`render ${n}`)
      if (n < 3) await revalidatePath('/news')
    }
    await app.settled()
    expect(writes.map((w) => w.body)).toEqual(['render 1', 'render 3'])
    const [first, second] = writes
    expect((second?.at ?? 0) - (first?.at ?? 0)).toBeGreaterThanOrEqual(CACHE_WRITE_INTERVAL - 5)
    expect([...kept.values()].map((e) => /render \d/.exec(e.body)?.[0])).toEqual(['render 3'])
    expect(app.renders()).toBe(3)
  })

  test('another key is written at once', async () => {
    const { store, writes } = remote()
    const app = news(store)
    await app.get('/news?page=1')
    await app.get('/news?page=2')
    await Bun.sleep(1)
    expect(writes.length).toBe(2)
  })
})

describe('the copy the build made', () => {
  const built = (age = 0): Record<string, CacheEntry> => ({
    '/news': {
      body: '<p>built</p>',
      status: 200,
      headers: [['content-type', 'text/html; charset=utf-8']],
      time: Date.now() - age * 1000,
    },
  })

  test('is served from memory: a store that takes no second write is not asked for one', async () => {
    const { store, writes } = remote()
    const app = news(store, {}, built())
    const all = await Promise.all(Array.from({ length: 5 }, () => app.get()))
    expect(all.map((r) => [r.status, state(r)])).toEqual(Array(5).fill([200, 'HIT']))
    expect(new Set(await Promise.all(all.map(text)))).toEqual(new Set(['built']))
    await app.settled()
    expect([app.renders(), writes.length, app.errors.length]).toEqual([0, 0, 0])
  })

  test('gives way to the first copy rendered after it', async () => {
    const { store, writes } = remote()
    const app = news(store, {}, built(120))
    const stale = await app.get()
    expect([state(stale), await text(stale)]).toEqual(['STALE', 'built'])
    await app.settled()
    const next = await app.get()
    expect([state(next), await text(next)]).toEqual(['HIT', 'render 1'])
    expect(writes.map((w) => w.body)).toEqual(['render 1'])
  })

  test('is gone after revalidatePath', async () => {
    const app = news(remote().store, {}, built())
    expect(await text(await app.get())).toBe('built')
    await revalidatePath('/news')
    const next = await app.get()
    expect([state(next), await text(next)]).toEqual(['MISS', 'render 1'])
  })
})

test('Workers KV: a write another isolate was faster with is no error', async () => {
  const errors: unknown[] = []
  const KV = {
    get: async () => null,
    put: () => Promise.reject(new Error('KV PUT failed: 429 Too Many Requests')),
    delete: async () => {},
    list: async () => ({ keys: [], list_complete: true }),
  }
  const tasks: Promise<unknown>[] = []
  const handler = createHandler({
    routes: [
      {
        id: '/news',
        pattern: '/news',
        layouts: [],
        page: { revalidate: 60, default: () => new SSRNode('<p>news</p>') as never },
      },
    ],
    manifest,
    options: { cache: { store: { driver: 'cloudflare-kv', binding: 'KV' } } },
    hooks: { handleError: ({ error }) => void errors.push(error) },
  })
  const res = await handler(
    new Request('http://localhost/news', { headers: { accept: 'text/html' } }),
    { env: { KV }, ctx: { waitUntil: (t: Promise<unknown>) => tasks.push(t) } },
  )
  expect(res.status).toBe(200)
  await Promise.all(tasks)
  expect(errors).toEqual([])
  expect(logged).not.toHaveBeenCalled()
})
