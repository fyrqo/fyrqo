/**
 * `app.session.store` as the app's own `SessionStore` (RFC 0018): only the id in the cookie, the data in the store;
 * rotation and sign-out remove the old id; the cookie's timeouts hold whatever the store keeps; and a store that
 * throws fails the request closed. The custom store is the one docs/guide/sessions.md shows, run as written.
 */
import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { SESSION_IDLE, SESSION_MAX_AGE } from '#config/defaults'
import type { SessionValues } from '#router'
import { memoryKv } from '../../src/data/index.ts'
import { type App, createHandler } from '../../src/server/handler.ts'
import { SSRNode } from '../../src/server/runtime.ts'
import {
  kvSessionStore,
  memorySessionStore,
  openSession,
  type SessionStore,
  sessionConfig,
} from '../../src/server/session.ts'

const KEY = 'k'.repeat(32)
const env = { FYRQO_TEST_SESSION: KEY }

const real = Date.now
afterEach(() => {
  Date.now = real
})
/** Sets the clock, in seconds. */
const at = (seconds: number): void => {
  Date.now = () => seconds * 1000
}

/** The `ts` block under `title="src/lib/sessions.ts"` in the sessions guide, written out to be imported. */
const out = join(import.meta.dir, '.compiled-session-store')
afterAll(() => rmSync(out, { recursive: true, force: true }))
async function guideStore(): Promise<(redis: FakeRedis, prefix?: string) => SessionStore> {
  const guide = readFileSync(join(import.meta.dir, '../../../../docs/guide/sessions.md'), 'utf8')
  const code = /```ts title="src\/lib\/sessions\.ts"\n([\s\S]*?)```/.exec(guide)?.[1]
  if (!code) throw new Error('the guide has no src/lib/sessions.ts example')
  mkdirSync(out, { recursive: true })
  const file = join(out, 'sessions.ts')
  writeFileSync(file, code)
  const mod: unknown = await import(file)
  const make: unknown = typeof mod === 'object' && mod ? Reflect.get(mod, 'redisSessions') : null
  if (typeof make !== 'function') throw new Error('the example exports no redisSessions')
  return (redis, prefix) => Reflect.apply(make, undefined, [redis, prefix])
}

/** Redis's calls as node-redis has them, in memory, with `EX` honoured and each write's `EX` kept. */
class FakeRedis {
  readonly data = new Map<string, { value: string; until: number; ex: number }>()
  async get(key: string): Promise<string | null> {
    const e = this.data.get(key)
    return e && e.until > Date.now() ? e.value : null
  }
  async set(key: string, value: string, options: { EX: number }): Promise<unknown> {
    this.data.set(key, { value, until: Date.now() + options.EX * 1000, ex: options.EX })
    return 'OK'
  }
  async del(key: string): Promise<unknown> {
    return this.data.delete(key) ? 1 : 0
  }
}

/** A store that throws on the calls named in `failing`, else does what `inner` does. */
function flaky(inner: SessionStore, failing: Set<string>): SessionStore {
  const down = (op: string): Error => new Error(`${op}: connection refused`)
  return {
    get: (id) => (failing.has('get') ? Promise.reject(down('get')) : inner.get(id)),
    set: (id, data, o) =>
      failing.has('set') ? Promise.reject(down('set')) : inner.set(id, data, o),
    delete: (id) => (failing.has('delete') ? Promise.reject(down('delete')) : inner.delete(id)),
  }
}

/** `POST /login` signs in (a new id), `GET /me` needs a session, `DELETE /me` signs out. */
function app(
  store: SessionStore,
  session: { idle?: number; maxAge?: number } = {},
  more: Partial<App> = {},
) {
  return createHandler({
    ...more,
    manifest: { islands: {}, loader: '' },
    routes: [
      {
        id: '/login',
        pattern: '/login',
        layouts: [],
        endpoint: {
          POST: async (ctx) => {
            await ctx.session.regenerate()
            ctx.session.set('userId', 'u1')
            ctx.cookies.set('seen', '1')
            return new Response('in')
          },
        },
      },
      {
        id: '/me',
        pattern: '/me',
        layouts: [],
        endpoint: {
          guard: (ctx) => ctx.session.has('userId'),
          GET: (ctx) => Response.json({ user: ctx.session.get('userId') }),
          DELETE: (ctx) => {
            ctx.session.destroy()
            return new Response('out')
          },
        },
      },
    ],
    options: {
      session: { cookie: 'sid', secretEnv: 'FYRQO_TEST_SESSION', store, ...session },
      builtins: [],
      trustedOrigins: [],
      dev: false,
    },
  })
}

type Handler = ReturnType<typeof app>
const sidOf = (r: Response): string | undefined =>
  r.headers
    .getSetCookie()
    .find((c) => c.startsWith('sid='))
    ?.split(';')[0]
const login = (handle: Handler, cookie?: string) =>
  handle(
    new Request('http://localhost/login', {
      method: 'POST',
      headers: { origin: 'http://localhost', ...(cookie ? { cookie } : {}) },
    }),
    { env },
  )
const me = (handle: Handler, cookie: string, method = 'GET') =>
  handle(new Request('http://localhost/me', { method, headers: { cookie } }), { env })
const idOf = async (sid: string): Promise<string> =>
  (await openSession(decodeURIComponent(sid.slice(4)), [KEY], 'sid'))?.i ?? ''

describe("the guide's custom store", () => {
  test('only the id in the cookie; the data in the store, kept as long as the session can live', async () => {
    const redis = new FakeRedis()
    const handle = app((await guideStore())(redis))
    at(1000)
    const sid = sidOf(await login(handle)) ?? ''
    const payload = await openSession(decodeURIComponent(sid.slice(4)), [KEY], 'sid')
    expect(payload).toMatchObject({ d: {}, s: 1 })
    // 16 random bytes: the store's key is never one a client chose.
    expect(payload?.i).toMatch(/^[\w-]{22}$/)
    const kept = redis.data.get(`session:${payload?.i}`)
    expect(JSON.parse(kept?.value ?? '')).toEqual({ userId: 'u1' })
    expect(kept?.ex).toBe(Math.min(SESSION_IDLE, SESSION_MAX_AGE))
    expect(await (await me(handle, sid)).json()).toEqual({ user: 'u1' })
  })

  test('signing in again rotates the id; signing out deletes it, and a copied cookie stops working', async () => {
    const redis = new FakeRedis()
    const handle = app((await guideStore())(redis, 'app1:'))
    const first = sidOf(await login(handle)) ?? ''
    const second = sidOf(await login(handle, first)) ?? ''
    const [old, rotated] = [await idOf(first), await idOf(second)]
    expect(rotated).not.toBe(old)
    expect(redis.data.has(`app1:${old}`)).toBe(false)
    expect((await me(handle, first)).status).toBe(403)
    expect((await me(handle, second)).status).toBe(200)
    const out = await me(handle, second, 'DELETE')
    expect(out.headers.getSetCookie()).toContain(
      'sid=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax',
    )
    expect(redis.data.size).toBe(0)
    expect((await me(handle, second)).status).toBe(403)
  })
})

describe('expiry', () => {
  test("the cookie's idle and absolute timeouts hold whatever the store keeps", async () => {
    // This store never expires anything.
    const data = new Map<string, SessionValues>()
    const forever: SessionStore = {
      get: async (id) => data.get(id) ?? null,
      set: async (id, d) => void data.set(id, d),
      delete: async (id) => void data.delete(id),
    }
    const handle = app(forever, { idle: 40, maxAge: 100 })
    at(1000)
    const sid = sidOf(await login(handle)) ?? ''
    at(1039)
    const kept = await me(handle, sid)
    expect(kept.status).toBe(200)
    // Kept alive past a quarter of the idle time: a fresh cookie, from the last request.
    const alive = sidOf(kept) ?? ''
    at(1078)
    expect((await me(handle, alive)).status).toBe(200)
    at(1079)
    expect((await me(handle, sid)).status).toBe(403)
    // Past the absolute timeout, however active.
    at(1100)
    expect((await me(handle, alive)).status).toBe(403)
  })

  test("the store's TTL: the idle timeout, less near the absolute one", async () => {
    const ttls: number[] = []
    const inner = memorySessionStore()
    const handle = app(
      {
        ...inner,
        set: (id, d, o) => {
          ttls.push(o.ttl)
          return inner.set(id, d, o)
        },
      },
      { idle: 40, maxAge: 100 },
    )
    at(1000)
    let sid = sidOf(await login(handle)) ?? ''
    // Each request past a quarter of the idle time writes it again, with what is left of the session's life.
    for (const t of [1030, 1065, 1099]) {
      at(t)
      sid = sidOf(await me(handle, sid)) ?? ''
    }
    expect(ttls).toEqual([40, 40, 35, 1])
    // A memory store drops data past its TTL.
    const store = memorySessionStore()
    at(2000)
    await store.set('a', { n: 1 }, { ttl: 1 })
    expect(await store.get('a')).toEqual({ n: 1 })
    at(2001)
    expect(await store.get('a')).toBeNull()
  })
})

describe('a store that throws fails the request closed', () => {
  test('reading, signing in and signing out each answer 500, with no session and no cookie', async () => {
    const failing = new Set<string>()
    const handle = app(flaky(memorySessionStore(), failing))
    const sid = sidOf(await login(handle)) ?? ''
    const errors: unknown[] = []
    const log = console.error
    console.error = (...args: unknown[]) => void errors.push(args)
    try {
      // Reading: neither the session (open) nor an anonymous visitor (the guard's 403).
      failing.add('get')
      const read = await me(handle, sid)
      expect(read.status).toBe(500)
      expect(await read.text()).not.toContain('u1')
      expect(read.headers.getSetCookie()).toEqual([])
      failing.clear()
      // Signing out: the store kept the session, so no "signed out", and the cookie isn't cleared.
      failing.add('delete')
      const out = await me(handle, sid, 'DELETE')
      expect(out.status).toBe(500)
      expect(out.headers.getSetCookie()).toEqual([])
      failing.clear()
      expect((await me(handle, sid)).status).toBe(200)
      // Signing in: no cookie for data the store didn't keep, nor the route's other cookies.
      failing.add('set')
      const failed = await login(handle)
      expect(failed.status).toBe(500)
      expect(failed.headers.getSetCookie()).toEqual([])
    } finally {
      console.error = log
    }
    expect(String(errors.flat())).toContain('session store: get failed')
  })

  test("handleError hears of it once, the log names the request, and a browser gets the app's error page", async () => {
    const failing = new Set<string>()
    const heard: string[] = []
    const handle = app(
      flaky(memorySessionStore(), failing),
      {},
      {
        hooks: {
          handleError: ({ error, ctx, status, where }) =>
            void heard.push(`${ctx.requestId} ${where} ${status} ${error}`),
        },
        fallbacks: [
          {
            pattern: '/',
            error: {
              page: { default: (p) => new SSRNode(`<h1>Sorry: ${p.message}</h1>`) as never },
              layouts: [
                // A layout that greets the visitor: it cannot, and the page comes without it.
                {
                  loader: (ctx) => ctx.session.get('userId'),
                  default: (p) => p.children as never,
                },
              ],
            },
          },
        ],
      },
    )
    const sid = sidOf(await login(handle)) ?? ''
    const ask = async (method: string, path: string, id: string, accept: string) => {
      const lines: string[] = []
      const log = console.error
      console.error = (...args: unknown[]) => void lines.push(String(args[0]))
      heard.length = 0
      try {
        const answer = await handle(
          new Request(`http://localhost${path}`, {
            method,
            headers: { accept, cookie: sid, 'x-request-id': id },
          }),
          { env },
        )
        return { answer, body: await answer.text(), lines }
      } finally {
        console.error = log
      }
    }
    failing.add('get')
    const page = await ask('GET', '/nowhere', 'read-1', 'text/html')
    expect(page.answer.status).toBe(500)
    expect(page.body).toContain('<h1>Sorry: Something went wrong</h1>')
    expect(page.answer.headers.get('cache-control')).toBe('no-store')
    expect(heard[0]).toBe('read-1 request 500 Error: [fyrqo] session store: get failed')
    expect(page.lines[0]).toBe('[fyrqo] /nowhere (request read-1):')
    const data = await ask('GET', '/me', 'read-2', 'application/json')
    expect(data.answer.status).toBe(500)
    expect(JSON.parse(data.body)).toMatchObject({ status: 500, message: 'Something went wrong' })
    expect(heard).toEqual(['read-2 request 500 Error: [fyrqo] session store: get failed'])
    failing.clear()
    failing.add('delete')
    const out = await ask('DELETE', '/me', 'write-1', 'application/json')
    expect(out.answer.status).toBe(500)
    expect(JSON.parse(out.body)).toMatchObject({ status: 500, message: 'Something went wrong' })
    expect(heard).toEqual(['write-1 request 500 Error: [fyrqo] session store: delete failed'])
    expect(out.lines).toEqual(['[fyrqo] /me (request write-1):'])
  })
})

describe('the built-in stores and the options', () => {
  test('kvSessionStore: the data under its prefix; anything but an object is no session', async () => {
    const kv = memoryKv()
    const store = kvSessionStore(kv, 's:')
    await store.set('abc', { user: 'ada' }, { ttl: 60 })
    expect(await kv.get('s:abc')).toEqual({ user: 'ada' })
    expect(await store.get('abc')).toEqual({ user: 'ada' })
    await store.delete('abc')
    expect(await store.get('abc')).toBeNull()
    await kv.set('s:odd', ['not', 'a', 'session'])
    expect(await store.get('odd')).toBeNull()
  })

  test('a store that lost its methods (written as JSON) is refused, not read as the cookie', () => {
    const store = memorySessionStore()
    expect(sessionConfig({ store }, false).store).toBe(store)
    // What a store object in fyrqo.config.ts would become in options.json.
    const lost = JSON.parse(JSON.stringify({ store })) as { store: SessionStore }
    expect(() => sessionConfig(lost, false)).toThrow('app.session.store')
  })
})
