/**
 * `drivers` in src/hooks.ts reach the handler the build makes: a request gets the app's own stores, a driver
 * function is made once with the first request's bindings, and the stores Fyrqo keeps for itself (sessions in
 * `ctx.kv`, the `database` job queue) use them too.
 */
import { expect, test } from 'bun:test'
import { signal } from '../../src/core/index.ts'
import {
  type Database,
  type KvStore,
  memoryKv,
  memoryPubSub,
  sqlite,
} from '../../src/data/index.ts'
import type { RequestContext } from '../../src/router/index.ts'
import { createHandler } from '../../src/server/handler.ts'
import { defineStore, useStore } from '../../src/store/index.ts'
import { setStoreSync } from '../../src/store/store.ts'
import { decodeSync, encodeSync } from '../../src/store/sync.ts'
import { asServer } from '../store/as-server.ts'

/** A database with a method of its own, counting what it ran. */
function countingDb(): Database & { ran: string[]; ping(): string } {
  const inner = sqlite()
  const ran: string[] = []
  return {
    ran,
    ping: () => 'pong',
    dialect: 'sqlite',
    query: (sql, params) => {
      ran.push(sql)
      return inner.query(sql, params)
    },
    run: (sql, params) => {
      ran.push(sql)
      return inner.run(sql, params)
    },
  }
}

test('a request gets the drivers of src/hooks.ts, made once with the bindings of the first request', async () => {
  const db = countingDb()
  const cache: KvStore = memoryKv()
  const envs: Record<string, unknown>[] = []
  const handler = createHandler({
    manifest: { islands: {}, loader: '' },
    options: { data: { kvs: { other: { driver: 'memory' } } } },
    hooks: {
      drivers: {
        db: ({ env }) => {
          envs.push(env)
          return db
        },
        kvs: { cache },
      },
    },
    routes: [
      {
        id: '/x',
        pattern: '/x',
        layouts: [],
        endpoint: {
          async GET(ctx: RequestContext) {
            await ctx.kvs.cache?.set('hits', ((await ctx.kvs.cache?.get<number>('hits')) ?? 0) + 1)
            const rows = await ctx.db.query('SELECT 1 AS one')
            return Response.json({
              rows,
              dialect: ctx.db.dialect,
              named: Object.keys(ctx.kvs).sort(),
            })
          },
        },
      },
    ],
  })
  const platform = { env: { DATABASE_URL: 'postgres://from-the-binding' } }
  const first = await handler(new Request('http://localhost/x'), platform)
  expect(await first.json()).toEqual({
    rows: [{ one: 1 }],
    dialect: 'sqlite',
    named: ['cache', 'other'],
  })
  await handler(new Request('http://localhost/x'), platform)
  expect(envs.length).toBe(1)
  expect(envs[0]?.DATABASE_URL).toBe('postgres://from-the-binding')
  expect(db.ran).toEqual(['SELECT 1 AS one', 'SELECT 1 AS one'])
  expect(await cache.get('hits')).toBe(2)
})

test('sessions kept in ctx.kv use the app’s own KV driver', async () => {
  process.env.FYRQO_DRIVERS_TEST_SECRET = 'k'.repeat(32)
  const kv = memoryKv()
  const writes: string[] = []
  const handler = createHandler({
    manifest: { islands: {}, loader: '' },
    options: { session: { store: 'kv', secretEnv: 'FYRQO_DRIVERS_TEST_SECRET' } },
    hooks: {
      drivers: {
        kv: {
          get: (k) => kv.get(k),
          set: (k, v, o) => {
            writes.push(k)
            return kv.set(k, v, o)
          },
          delete: (k) => kv.delete(k),
        },
      },
    },
    routes: [
      {
        id: '/x',
        pattern: '/x',
        layouts: [],
        endpoint: {
          GET(ctx: RequestContext) {
            ctx.session.set('n', 1)
            return new Response('ok')
          },
        },
      },
    ],
  })
  const res = await handler(new Request('http://localhost/x'))
  expect(res.status).toBe(200)
  expect(writes.length).toBe(1)
  delete process.env.FYRQO_DRIVERS_TEST_SECRET
})

test('drivers.pubsub reaches `sync` stores: an endpoint’s change is published, and a message from another instance applied', async () => {
  const broker = memoryPubSub()
  const sent: string[] = []
  broker.subscribe('fyrqo:store:hits', (m) => sent.push(m))
  const hits = defineStore('hits', () => ({ n: signal(0) }), { scope: 'app', sync: true })
  const handler = createHandler({
    manifest: { islands: {}, loader: '' },
    hooks: { drivers: { pubsub: () => broker } },
    routes: [
      {
        id: '/hit',
        pattern: '/hit',
        layouts: [],
        endpoint: {
          async POST() {
            const store = useStore(hits)
            store.n.value++
            return Response.json(store.n.value)
          },
        },
      },
    ],
  })
  try {
    expect(
      await (await handler(new Request('http://localhost/hit', { method: 'POST' }))).json(),
    ).toBe(1)
    await new Promise((r) => setTimeout(r, 0))
    expect(sent.map((m) => decodeSync(m)?.d)).toEqual([{ n: 1 }])
    await broker.publish(
      'fyrqo:store:hits',
      encodeSync({ i: 'elsewhere', t: Date.now() + 60_000, v: 1, d: { n: 41 } }),
    )
    await new Promise((r) => setTimeout(r, 0))
    expect(
      await (await handler(new Request('http://localhost/hit', { method: 'POST' }))).json(),
    ).toBe(42)
  } finally {
    useStore(hits).$dispose()
  }
})

test('a drivers.pubsub that is not a PubSub is refused when first used, saying what it needs', () => {
  const handler = createHandler({
    manifest: { islands: {}, loader: '' },
    // @ts-expect-error not a PubSub: it has no subscribe
    hooks: { drivers: { pubsub: { publish: async () => {} } } },
    routes: [],
  })
  void handler
  const sync = defineStore('sync-refused', () => ({ n: signal(0) }), { scope: 'app', sync: true })
  try {
    expect(() => asServer(() => useStore(sync))).toThrow(
      'drivers.pubsub in src/hooks.ts is not a PubSub: it needs publish, subscribe',
    )
  } finally {
    // The next handler installs its own; until then, no broker.
    setStoreSync(undefined)
  }
})

test('unrelated requests leave named databases and KV stores unopened', async () => {
  const opened: string[] = []
  const handler = createHandler({
    manifest: { islands: {}, loader: '' },
    hooks: {
      drivers: {
        dbs: {
          reporting: () => {
            opened.push('db')
            return countingDb()
          },
        },
        kvs: {
          cache: () => {
            opened.push('kv')
            return memoryKv()
          },
        },
      },
    },
    routes: [
      {
        id: '/x',
        pattern: '/x',
        layouts: [],
        endpoint: {
          GET(ctx: RequestContext) {
            if (ctx.url.searchParams.has('report')) return new Response(ctx.dbs.reporting?.dialect)
            return new Response(Object.keys(ctx.dbs).join(','))
          },
        },
      },
    ],
  })
  expect(await (await handler(new Request('http://localhost/x'))).text()).toBe('reporting')
  expect(opened).toEqual([])
  for (let i = 0; i < 2; i++)
    expect(await (await handler(new Request('http://localhost/x?report'))).text()).toBe('sqlite')
  expect(opened).toEqual(['db'])
})
