/**
 * What a request leaves behind when the host ends it in the middle of its work, as Workers do half a minute after its
 * visitor left or when its CPU time is used up: its calls to the outside never come back. Whatever others wait for is
 * done again by one of them, and nothing stays blocked.
 */
import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from 'bun:test'
import { AsyncLocalStorage } from 'node:async_hooks'
import { type Database, type KvStore, memoryKv, sqlite } from '#data'
import { job, jobsHost } from '#jobs'
import type { Conn } from '#realtime/server'
import type { EndpointModule, PageModule } from '#router'
import type { CacheEntry, CacheStore } from '../../src/server/cache.ts'
import { createHandler } from '../../src/server/handler.ts'
import { serverLifecycle } from '../../src/server/plugins.ts'
import { SSRNode } from '../../src/server/runtime.ts'

/** A request, and how many of its calls to the outside come back before the host ends it. */
class Visit {
  calls = 0
  over = false
  #end: () => void = () => {}
  /** Settles when the host ends it. */
  readonly ended = new Promise<never>((_, reject) => {
    this.#end = () => {
      this.over = true
      reject(new Error('This promise was created by a request that has since ended'))
    }
  })
  constructor(readonly last: number = Number.POSITIVE_INFINITY) {
    // Nobody may be waiting.
    this.ended.catch(() => {})
  }
  async call(): Promise<void> {
    if (this.calls++ < this.last) return Bun.sleep(1)
    this.#end()
    return new Promise(() => {})
  }
}
const visits = new AsyncLocalStorage<Visit>()

/**
 * The rule of the Workers runtime for a promise that one request made and another waits for: it is rejected as soon as
 * the first has ended, for those who wait and for those who come later. The timers of a request end with it.
 */
function asOnWorkers(): () => void {
  const start = setTimeout
  Reflect.set(globalThis, 'setTimeout', (run: (...args: unknown[]) => void, ms?: number) => {
    const visit = visits.getStore()
    return start(() => {
      if (!visit?.over) run()
    }, ms)
  })
  const { then, catch: caught } = Promise.prototype
  const makers = new WeakMap<object, Visit>()
  Reflect.set(Promise.prototype, 'then', function (this: Promise<unknown>, ...on: []) {
    const made = then.apply(this, on)
    const visit = visits.getStore()
    if (visit) makers.set(made, visit)
    return made
  })
  Reflect.set(Promise.prototype, 'catch', function (this: Promise<unknown>, failed: () => void) {
    const maker = makers.get(this)
    if (!maker || maker === visits.getStore()) return then.call(this, undefined, failed)
    return then.call(Promise.race([this, maker.ended]), undefined, failed)
  })
  return () => {
    Reflect.set(globalThis, 'setTimeout', start)
    Reflect.set(Promise.prototype, 'then', then)
    Reflect.set(Promise.prototype, 'catch', caught)
  }
}

/** `store`, each of whose calls goes to the outside in the request that makes it. */
function outside<T extends object>(store: T): T {
  return new Proxy(store, {
    get(target, name) {
      const value: unknown = Reflect.get(target, name)
      if (typeof value !== 'function') return value
      return async (...args: unknown[]) => {
        await visits.getStore()?.call()
        return Reflect.apply(value, target, args)
      }
    },
  })
}
/** Two calls to the outside. */
async function work(): Promise<string> {
  for (let n = 0; n < 2; n++) await visits.getStore()?.call()
  return 'done'
}

type AppOf = Parameters<typeof createHandler>[0]
const ok: EndpointModule = { GET: () => Response.json('ok') }

/** An app with `leaf` at `/x`: asks it, as the visit given. */
function app(
  parts: Omit<AppOf, 'routes' | 'manifest'>,
  leaf: { page: PageModule } | { endpoint: EndpointModule } = { endpoint: ok },
) {
  const handler = createHandler({
    manifest: { islands: {}, loader: '' },
    lifecycle: serverLifecycle,
    routes: [{ id: '/x', pattern: '/x', layouts: [], ...leaf }],
    ...parts,
  })
  return (visit = new Visit(), init?: RequestInit) =>
    visits.run(visit, () => handler(new Request('http://localhost/x', init), { env: {} }))
}

/** A cache store on the network. */
function remoteCache(): CacheStore {
  const kept = new Map<string, CacheEntry>()
  return outside<CacheStore>({
    get: async (key) => kept.get(key),
    set: async (key, entry) => void kept.set(key, entry),
    delete: async (key) => void kept.delete(key),
  })
}

const post = { method: 'POST', headers: { 'idempotency-key': '"order-7"' } }

/** The places where a request does something for others too: an app made anew for each run. */
const PLACES: Record<string, () => (visit?: Visit) => Promise<Response>> = {
  'a page with `revalidate`': () => {
    const page = {
      revalidate: 60,
      loader: work,
      default: () => new SSRNode('<p>news</p>') as never,
    }
    return app({ options: { cache: { store: remoteCache() } } }, { page })
  },
  '`init`': () => app({ hooks: { init: async () => void (await work()) } }),
  '`onStart`': () => app({ hooks: { onStart: async () => void (await work()) } }),
  'the tables of the job queue': () => {
    const db: Database = outside(sqlite())
    const POST: EndpointModule['POST'] = async (ctx) => {
      await ctx.jobs.send('mail', {})
      return Response.json('ok')
    }
    const ask = app(
      {
        hooks: { drivers: { db } },
        options: { jobs: { driver: 'database' } },
        jobs: { modules: { mail: job({ run() {} }) }, host: jobsHost },
      },
      { endpoint: { POST } },
    )
    return (visit) => ask(visit, { method: 'POST' })
  },
  'a limit without a counter in the store': () => {
    const { get, set, delete: del } = memoryKv()
    const kv: KvStore = outside({ get, set, delete: del })
    return app({
      hooks: { drivers: { kv } },
      options: { rateLimit: { '/x': { limit: 9, window: 60 } } },
    })
  },
}

describe('a request the host ends at any of its calls to the outside', () => {
  let undo: (() => void)[] = []
  beforeEach(() => {
    const log = spyOn(console, 'log').mockImplementation(() => {})
    undo = [asOnWorkers(), () => log.mockRestore()]
  })
  afterEach(() => {
    for (const back of undo) back()
  })

  /** The status, or that no answer came. */
  const soon = async (answer: Promise<Response>): Promise<number | string> =>
    Promise.race([answer.then((r) => r.status), Bun.sleep(400).then(() => 'no answer')])

  test.each(Object.entries(PLACES))(
    '%s: those who wait, and later ones, get their answer',
    async (_, make) => {
      const whole = new Visit()
      expect((await make()(whole)).status).toBe(200)
      expect(whole.calls).toBeGreaterThan(1)
      const ends: unknown[] = []
      for (let last = 0; last < whole.calls; last++) {
        const ask = make()
        void ask(new Visit(last))
        const waiting = [soon(ask()), soon(ask())]
        ends.push([last, ...(await Promise.all(waiting)), await soon(ask())])
      }
      expect(ends).toEqual(ends.map((_, last) => [last, 200, 200, 200]))
    },
  )

  test('a frame of a channel: those that come later are handled, and the stream gets their answers', async () => {
    const chat = {
      say: async (conn: Conn, word: unknown) => {
        await work()
        conn.emit('heard', word)
      },
    }
    for (const last of [0, 1]) {
      const kept: Promise<unknown>[] = []
      const handler = createHandler({
        manifest: { islands: {}, loader: '' },
        routes: [],
        channels: { chat },
      })
      const ask = (visit: Visit, path: string, init?: RequestInit) =>
        visits.run(visit, () =>
          handler(new Request(`http://localhost/_fyrqo/ch/chat${path}`, init), {
            waitUntil: (task: Promise<unknown>) => void kept.push(task),
          }),
        )
      const stream = await ask(new Visit(), '', { headers: { accept: 'text/event-stream' } })
      const reader = stream.body?.getReader()
      const read = async () => new TextDecoder().decode((await reader?.read())?.value)
      const { id = '', token = '' } = JSON.parse((await read()).slice('data: '.length))
      const say = (visit: Visit, d: string) =>
        ask(visit, `?sid=${id}`, {
          method: 'POST',
          headers: { 'x-fyrqo-channel-token': token },
          body: JSON.stringify({ t: 'emit', e: 'say', d }),
        })
      const first = new Visit(last)
      expect((await say(first, 'one')).status).toBe(204)
      await first.ended.catch(() => {})
      expect((await say(new Visit(), 'two')).status).toBe(204)
      expect(await Promise.race([read(), Bun.sleep(400)])).toContain('"d":"two"')
      // The host keeps alive what goes on without the visitor: how the connection began, and the two handlers.
      expect(kept).toHaveLength(3)
      await reader?.cancel()
    }
  })

  test('a request with an `Idempotency-Key`: a repeat runs, or gets a 409 as long as the store says it may have run', async () => {
    const note = 'fyrqo:idem-run:/x::order-7'
    const make = () => {
      const kv = memoryKv()
      const POST = async () => Response.json(await work(), { status: 201 })
      const ask = app(
        { hooks: { drivers: { kv: outside(kv) } } },
        { endpoint: { idempotent: {}, POST } },
      )
      return { kv, ask: (visit?: Visit) => ask(visit, post) }
    }
    const whole = new Visit()
    expect((await make().ask(whole)).status).toBe(201)
    const ends: unknown[] = []
    for (let last = 0; last < whole.calls; last++) {
      const { kv, ask } = make()
      const first = new Visit(last)
      void ask(first)
      await first.ended.catch(() => {})
      const seen = [(await kv.get(note)) !== null, await soon(ask())]
      // The note ends after five minutes.
      await kv.delete(note)
      ends.push([...seen, await soon(ask())])
    }
    const before = [false, 201, 201]
    const since = [true, 409, 201]
    // Two reads and the note; the two calls of the handler, and the answer's record.
    expect(ends).toEqual([before, before, before, since, since, since])
  })
})

describe('a request whose work takes too long', () => {
  beforeEach(() => void jest.useFakeTimers())
  afterEach(() => void jest.useRealTimers())
  const pass = async (ms: number) => {
    jest.advanceTimersByTime(ms)
    for (let n = 0; n < 60; n++) await Promise.resolve()
  }

  test('a page is rendered by another one after half a minute, and the first may still store its own', async () => {
    const renders: ((n: number) => void)[] = []
    const page = {
      revalidate: 60,
      loader: () => new Promise<number>((done) => void renders.push(done)),
      default: (p: { data: unknown }) => new SSRNode(`<p>${String(p.data)}</p>`) as never,
    }
    const ask = app({}, { page })
    const shown = async (r: Promise<Response>) => [
      (await r).headers.get('x-fyrqo-cache'),
      /<p>(.*)<\/p>/.exec(await (await r).text())?.[1],
    ]
    const first = ask()
    await pass(20_000)
    const second = ask()
    await pass(9_000)
    expect(renders).toHaveLength(1)
    await pass(2_000)
    expect(renders).toHaveLength(2)
    renders[1]?.(2)
    expect(await shown(second)).toEqual(['MISS', '2'])
    expect(await shown(ask())).toEqual(['HIT', '2'])
    renders[0]?.(1)
    expect(await shown(first)).toEqual(['MISS', '1'])
  })
})
