import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { compile } from '#compiler'
import type { PageModule, RouteDef, Session } from '#router'
import { SERVER_EXPORTS } from '../../src/compiler/server-exports.ts'
import { securityRule } from '../../src/config/headers.ts'
import {
  cookieNamed,
  createCookies,
  parseCookies,
  serializeCookie,
} from '../../src/server/cookies.ts'
import { createHandler, redirect } from '../../src/server/handler.ts'
import { SSRNode } from '../../src/server/runtime.ts'
import {
  loadSession,
  memorySessionStore,
  noSession,
  openSession,
  requestSession,
  sealSession,
  sessionConfig,
  sessionSecrets,
} from '../../src/server/session.ts'

const KEY = 'k'.repeat(32)

const out = join(import.meta.dir, '.compiled-session')
afterAll(() => rmSync(out, { recursive: true, force: true }))
let seq = 0
/** A route module compiled for the server, as the build does. */
async function load<T>(source: string): Promise<T> {
  const { code } = compile(source, 'test.tsx', {
    mode: 'ssr',
    id: 'src/test.tsx',
    domRuntime: '#dom',
    ssrRuntime: '#server/runtime',
  })
  const file = join(out, `m${seq++}.ts`)
  await Bun.write(file, code)
  return import(file)
}

describe('cookies', () => {
  test('parse: decoded, the first of a name wins, bad names and encodings survive', () => {
    expect(parseCookies('a=1; b=hello%20world; a=2; c="q"; bad name=x; d=%zz; =e')).toEqual({
      a: '1',
      b: 'hello world',
      c: 'q',
      d: '%zz',
    })
    expect(parseCookies(null)).toEqual({})
    // One cookie, read as the jar reads it, without parsing a header that does not name it.
    const header = 'xsid=1; sid=%2Fa; sid=2'
    expect(cookieNamed(header, 'sid')).toBe(parseCookies(header).sid ?? '')
    expect(cookieNamed(header, 'sid')).toBe('/a')
    expect(cookieNamed('xsid=1', 'sid')).toBeUndefined()
    expect(cookieNamed('a=1', 'sid')).toBeUndefined()
    expect(cookieNamed(null, 'sid')).toBeUndefined()
  })
  test('serialize: secure defaults, options, and what browsers would refuse', () => {
    expect(serializeCookie('theme', 'dark mode')).toBe(
      'theme=dark%20mode; Path=/; Secure; HttpOnly; SameSite=Lax',
    )
    expect(
      serializeCookie('a', '1', {
        maxAge: 60.9,
        expires: new Date(0),
        domain: 'x.com',
        path: '/p',
        secure: false,
        httpOnly: false,
        sameSite: 'strict',
        partitioned: true,
        priority: 'high',
      }),
    ).toBe(
      'a=1; Max-Age=60; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Domain=x.com; Path=/p; SameSite=Strict; Partitioned; Priority=High',
    )
    expect(() => serializeCookie('bad name', '1')).toThrow('invalid cookie name')
    expect(() => serializeCookie('a', '1', { sameSite: 'none', secure: false })).toThrow(
      'SameSite=None needs Secure',
    )
    expect(() => serializeCookie('__Host-a', '1', { domain: 'x.com' })).toThrow('__Host-')
    expect(() => serializeCookie('__Secure-a', '1', { secure: false })).toThrow('__Secure-')
  })
  test('ctx.cookies: reads the request, appends Set-Cookie, and later reads see what was set', () => {
    const headers = new Headers()
    const cookies = createCookies(
      new Request('http://x/', { headers: { cookie: 'a=1; b=2' } }),
      headers,
    )
    expect(cookies.get('a')).toBe('1')
    cookies.set('c', '3')
    cookies.delete('b')
    expect(cookies.getAll()).toEqual({ a: '1', c: '3' })
    expect(headers.getSetCookie()).toEqual([
      'c=3; Path=/; Secure; HttpOnly; SameSite=Lax',
      'b=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/; Secure; HttpOnly; SameSite=Lax',
    ])
  })
})

/**
 * Sealed once by the Rust runtime (`session::seal`, key `"k" × 32`, cookie `sid`): the formats are one. The Rust
 * tests open one TS sealed the same way.
 */
const FROM_RUST =
  'v1.WGfTCh_tGS_MOis_nEXO_3zOz_9tW0b8aN-w-rf5B0WnlomNFe6GV-K7BtT1LZpxhk2V6r2F7YQA0COV9O_AUVcJydZU'

describe('session format', () => {
  test('seals and opens with any listed key, bound to the cookie name', async () => {
    const payload = { i: 'x', d: { a: 1 }, c: 1, a: 1 }
    const sealed = await sealSession(payload, KEY, 'sid')
    expect(sealed.startsWith('v1.')).toBe(true)
    expect(await openSession(sealed, ['n'.repeat(32), KEY], 'sid')).toEqual(payload)
    expect(await openSession(sealed, ['n'.repeat(32)], 'sid')).toBeNull()
    expect(await openSession(sealed, [KEY], 'other')).toBeNull()
    expect(await openSession('v2.x', [KEY], 'sid')).toBeNull()
    expect(await openSession('v1.@@', [KEY], 'sid')).toBeNull()
    expect(await openSession('v1.AAAA', [KEY], 'sid')).toBeNull()
  })
  test('opens a session the Rust runtime sealed, under its own cookie name only', async () => {
    expect((await openSession(FROM_RUST, [KEY], 'sid'))?.d).toEqual({ userId: 'u1' })
    expect(await openSession(FROM_RUST, [KEY], 'other')).toBeNull()
  })
})

describe('sessions', () => {
  const config = {
    cookie: 'sid',
    maxAge: 100,
    idle: 40,
    secretEnv: 'SESSION_SECRET',
    store: 'cookie' as const,
  }
  const at = (seconds: number) => {
    const real = Date.now
    Date.now = () => seconds * 1000
    return () => {
      Date.now = real
    }
  }

  test('a slower write cannot recreate a signed-out session', async () => {
    const config = sessionConfig({ cookie: 'sid' }, false)
    const store = memorySessionStore()
    const load = (cookies: Record<string, string>) =>
      loadSession(cookies, config, [KEY], undefined, store)
    const first = await load({})
    first.session.set('user', 'Ada')
    const sid = (await first.commit())?.split(';')[0]?.slice(4) ?? ''
    const slow = await load({ sid })
    expect(slow.session.get('user')).toBe('Ada')
    const out = await load({ sid })
    out.session.destroy()
    await out.commit()
    slow.session.set('pending', 1)
    expect(await slow.commit()).toBeNull()
    expect((await load({ sid })).session.get('user')).toBeUndefined()
  })

  test('timeouts, changes, regenerate and destroy', async () => {
    let restore = at(1000)
    const sealed = await sealSession({ i: 'x', d: { a: 1 }, c: 1000, a: 1000 }, KEY, 'sid')
    restore()
    restore = at(1005)
    const live = await loadSession({ sid: sealed }, config, [KEY])
    expect(live.session.isNew).toBe(false)
    expect(live.session.get('a')).toBe(1)
    expect(await live.commit()).toBeNull()
    live.session.set('b', 'x')
    expect(live.session.has('b')).toBe(true)
    const line = await live.commit()
    expect(line).toMatch(/^sid=v1\.[\w-]+; Max-Age=95; Path=\/; Secure; HttpOnly; SameSite=Lax$/)
    const id = live.session.id
    await live.session.regenerate()
    expect(live.session.id).not.toBe(id)
    expect(live.session.authAge()).toBe(0)
    live.session.delete('b')
    live.session.delete('missing')
    live.session.destroy()
    expect(live.session.get('a')).toBeUndefined()
    expect(live.session.authAge()).toBeUndefined()
    expect(await live.commit()).toBe('sid=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax')
    restore()
    restore = at(1041)
    expect((await loadSession({ sid: sealed }, config, [KEY])).session.isNew).toBe(true)
    restore()
    restore = at(1015)
    // Untouched for a quarter of the idle time: written again, so a busy session does not time out.
    expect(await (await loadSession({ sid: sealed }, config, [KEY])).commit()).toMatch(/^sid=v1\./)
    restore()
    const empty = await loadSession({}, config, [KEY])
    expect(await empty.commit()).toBeNull()
    empty.session.destroy()
    expect(await empty.commit()).toBeNull()
  })

  test('without the cookie: the session is there at once, and costs nothing until used', async () => {
    const config = sessionConfig({}, false)
    const loaded = loadSession({}, config, [KEY])
    // No promise: nothing to open, so a request without a session does not wait for one.
    if (loaded instanceof Promise)
      throw new Error('a request without the cookie waited for its session')
    expect(loaded.commit()).toBeNull()
    expect(loaded.session.isNew).toBe(true)
    // The id is drawn when read, and stays.
    const id = loaded.session.id
    expect(id).toMatch(/^[\w-]{22}$/)
    expect(loaded.session.id).toBe(id)
    // Written, it is sealed with that id, and a later request reads it back.
    loaded.session.set('user', 'ada')
    const cookie = await loaded.commit()
    const sealed = cookie?.split(';')[0]?.split('=').slice(1).join('=') ?? ''
    const again = await loadSession({ [config.cookie]: sealed }, config, [KEY])
    expect(again.session.id).toBe(id)
    expect(again.session.get('user')).toBe('ada')
    // Never read: an id is drawn when it is written.
    const unread = loadSession({}, config, [KEY])
    if (unread instanceof Promise) throw new Error('waited')
    unread.session.set('n', 1)
    const written = await unread.commit()
    const back = await loadSession(
      { [config.cookie]: written?.split(';')[0]?.split('=').slice(1).join('=') ?? '' },
      config,
      [KEY],
    )
    expect(back.session.id).toMatch(/^[\w-]{22}$/)
    expect(back.session.get('n')).toBe(1)
  })

  test("a request's session without the cookie: none until read, and written once used", async () => {
    const config = sessionConfig({}, false)
    const platform = { env: { SESSION_SECRET: KEY } }
    const untouched = requestSession(() => undefined, config, platform, false)
    if (untouched instanceof Promise)
      throw new Error('a request without the cookie waited for its session')
    expect(untouched.commit()).toBeNull()
    const used = requestSession(() => undefined, config, platform, false)
    if (used instanceof Promise) throw new Error('waited')
    used.session.set('user', 'ada')
    expect(used.session.isNew).toBe(true)
    const cookie = await used.commit()
    const sealed = cookie?.split(';')[0]?.split('=').slice(1).join('=') ?? ''
    const back = await requestSession(
      (name) => (name === config.cookie ? sealed : undefined),
      config,
      platform,
      false,
    )
    expect(back.session.get('user')).toBe('ada')
    expect(back.session.isNew).toBe(false)
  })

  test('config and keys: defaults, dev cookie name, rotation, and what is refused', () => {
    expect(sessionConfig({}, false).cookie).toBe('__Host-fyrqo-session')
    expect(sessionConfig({}, true).cookie).toBe('fyrqo-session')
    expect(sessionConfig({ cookie: 'x', maxAge: 5, idle: 2, secretEnv: 'K' }, false)).toEqual({
      cookie: 'x',
      maxAge: 5,
      idle: 2,
      secretEnv: 'K',
      store: 'cookie',
    })
    const env = { env: { SESSION_SECRET: `${KEY}, ${'o'.repeat(32)}` } }
    expect(sessionSecrets(config, env, false)).toEqual([KEY, 'o'.repeat(32)])
    expect(() => sessionSecrets(config, { env: { SESSION_SECRET: 'short' } }, false)).toThrow(
      'at least 32',
    )
    expect(() =>
      sessionSecrets({ ...config, secretEnv: 'FYRQO_TEST_NO_SUCH_KEY' }, {}, false),
    ).toThrow('need keys')
    const dev = sessionSecrets({ ...config, secretEnv: 'FYRQO_TEST_NO_SUCH_KEY' }, {}, true)
    expect(dev).toHaveLength(1)
    expect(sessionSecrets({ ...config, secretEnv: 'FYRQO_TEST_NO_SUCH_KEY' }, {}, true)).toEqual(
      dev,
    )
    const text =
      '[fyrqo] ctx.session needs the sessions plugin in fyrqo.config.ts: `plugins: [sessions()]`'
    expect(() => noSession.get('a')).toThrow(text)
    expect(() => noSession.id).toThrow(text)
    expect(() => noSession.isNew).toThrow(text)
    // The Rust runtime says the same.
    const rust = join(import.meta.dir, '../../../../crates/fyrqo/src/ctx.rs')
    expect(readFileSync(rust, 'utf8')).toContain(text)
  })

  test('without keys, a request gets an unusable session without an error made for it (RFC 0017)', async () => {
    const config = sessionConfig({ secretEnv: 'FYRQO_TEST_NO_SUCH_KEY' }, false)
    // Every request of such an app asks: an error made each time (its stack captured) cost a fifth more memory.
    const real = globalThis.Error
    let made = 0
    // A plain function, so a call with `new` or without one is counted alike.
    function counting(message?: string): Error {
      made++
      return new real(message)
    }
    counting.prototype = real.prototype
    globalThis.Error = counting as ErrorConstructor
    let sessions: Awaited<ReturnType<typeof requestSession>>[]
    try {
      sessions = await Promise.all(
        Array.from({ length: 3 }, () => requestSession(() => undefined, config, {}, false)),
      )
    } finally {
      globalThis.Error = real
    }
    expect(made).toBe(0)
    for (const { session } of sessions) expect(() => session.get('a')).toThrow('need keys')
  })
})

describe('the handler', () => {
  const manifest = { islands: {}, loader: '' }
  const app = (session: boolean) =>
    createHandler({
      manifest,
      routes: [
        {
          id: '/login',
          pattern: '/login',
          layouts: [],
          endpoint: {
            POST: async (ctx) => {
              await ctx.session.regenerate()
              ctx.session.set('userId', 'u1')
              return Response.redirect('http://localhost/me', 303)
            },
          },
        },
        {
          id: '/me',
          pattern: '/me',
          layouts: [],
          endpoint: {
            GET: (ctx) => {
              ctx.cookies.set('seen', '1')
              return Response.json({
                user: ctx.session.get('userId') ?? null,
                theme: ctx.cookies.get('theme') ?? null,
              })
            },
          },
        },
      ],
      ...(session
        ? {
            options: {
              session: { cookie: 'sid', secretEnv: 'FYRQO_TEST_SESSION' },
              builtins: [],
              trustedOrigins: [],
              dev: false,
            },
          }
        : {}),
    })

  test('a session set in one request is read in the next; cookies on any response', async () => {
    process.env.FYRQO_TEST_SESSION = KEY
    try {
      const handle = app(true)
      const login = await handle(
        new Request('http://localhost/login', {
          method: 'POST',
          headers: { origin: 'http://localhost' },
        }),
      )
      expect(login.status).toBe(303)
      const set = login.headers.getSetCookie().find((c) => c.startsWith('sid='))
      expect(set).toBeDefined()
      const sid = (set ?? '').split(';')[0] ?? ''
      const me = await handle(
        new Request('http://localhost/me', { headers: { cookie: `${sid}; theme=dark` } }),
      )
      expect(await me.json()).toEqual({ user: 'u1', theme: 'dark' })
      expect(me.headers.getSetCookie()).toContain('seen=1; Path=/; Secure; HttpOnly; SameSite=Lax')
    } finally {
      delete process.env.FYRQO_TEST_SESSION
    }
  })

  test('the client router is told that the session is another one, and leaves the redirect to the browser', async () => {
    const act =
      (change: (session: Session) => unknown, to?: string, status = 303) =>
      async (ctx: { session: Session }): Promise<Response> => {
        await change(ctx.session)
        return to ? new Response(null, { status, headers: { location: to } }) : new Response('here')
      }
    const paths = {
      '/in': act((s) => s.regenerate(), '/me'),
      '/out': act((s) => s.destroy(), 'https://other.example/'),
      '/stay': act((s) => s.destroy()),
      '/keep': act((s) => s.set('a', 1), '/me'),
      '/again': act((s) => s.destroy(), '/me', 307),
    }
    const handle = createHandler({
      manifest,
      routes: Object.entries(paths).map(([path, GET]) => ({
        id: path,
        pattern: path,
        layouts: [],
        endpoint: { GET, POST: GET },
      })),
      options: {
        session: { cookie: 'sid', secretEnv: 'FYRQO_TEST_SESSION' },
        builtins: [],
        trustedOrigins: [],
        dev: false,
      },
    })
    const answers = async (nav?: string) => {
      const out: unknown[] = []
      for (const method of ['GET', 'POST'])
        for (const path of Object.keys(paths)) {
          const { status, headers } = await handle(
            new Request(`http://localhost${path}`, {
              method,
              headers: { origin: 'http://localhost', ...(nav ? { 'x-fyrqo-nav': nav } : {}) },
            }),
            { env: { FYRQO_TEST_SESSION: KEY } },
          )
          out.push([path, status, headers.get('location'), headers.get('x-fyrqo-nav')])
        }
      return out
    }
    const told = [
      ['/in', 204, '/me', 'session'],
      ['/out', 204, 'https://other.example/', 'session'],
      ['/stay', 200, null, 'session'],
      ['/keep', 303, '/me', null],
    ]
    // A `307` keeps the method: the router sends the form again to where it leads.
    expect(await answers('1')).toEqual([
      ...told,
      ['/again', 204, '/me', 'session'],
      ...told,
      ['/again', 307, '/me', 'session'],
    ])
    // Without the router the browser follows the redirects itself. A service worker reads the word.
    const plain = [
      ['/in', 303, '/me', 'session'],
      ['/out', 303, 'https://other.example/', 'session'],
      ['/stay', 200, null, 'session'],
      ['/keep', 303, '/me', null],
      ['/again', 307, '/me', 'session'],
    ]
    expect(await answers()).toEqual([...plain, ...plain])
  })

  test('a session that no cookie can hold fails the request, and the log says what is in it', async () => {
    process.env.FYRQO_TEST_SESSION = KEY
    const error = spyOn(console, 'error').mockImplementation(() => {})
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    const save = async (length: number, options: { store?: 'kv'; dev?: boolean } = {}) => {
      const handle = createHandler({
        manifest,
        routes: [
          {
            id: '/save',
            pattern: '/save',
            layouts: [],
            endpoint: {
              POST: (ctx) => {
                ctx.session.set('userId', 'u1')
                ctx.session.set('about', 'x'.repeat(length))
                return new Response('saved')
              },
            },
          },
        ],
        options: {
          session: {
            cookie: 'sid',
            secretEnv: 'FYRQO_TEST_SESSION',
            store: options.store ?? 'cookie',
          },
          dev: options.dev ?? false,
        },
      })
      const res = await handle(new Request('http://localhost/save', { method: 'POST' }))
      return [res.status, res.headers.has('set-cookie')]
    }
    try {
      // Browsers take 4,096 bytes of name and value: `sid`, `v1.` and 12 + 16 bytes more than the JSON, as base64.
      const room = Math.floor(((4096 - 'sid'.length - 'v1.'.length) * 3) / 4) - 12 - 16
      const rest = JSON.stringify({
        i: 'x'.repeat(22),
        d: { userId: 'u1', about: '' },
        c: 1e9,
        a: 1e9,
      }).length
      expect(await save(room - rest)).toEqual([200, true])
      expect(await save(room - rest + 1)).toEqual([500, false])
      expect(String(error.mock.calls)).toContain(
        `a cookie of 4097 bytes, and browsers take 4096 at most. Its largest values: \`about\` (${room - rest + 3} bytes), \`userId\` (4 bytes)`,
      )
      expect(await save(50_000, { store: 'kv' })).toEqual([200, true])
      expect(warn).not.toHaveBeenCalled()
      // In development it says so before that, once.
      for (const length of [1000, 2500, 2600]) await save(length, { dev: true })
      expect(warn.mock.calls.flat().filter((m) => String(m).includes('a cookie of'))).toHaveLength(
        1,
      )
    } finally {
      delete process.env.FYRQO_TEST_SESSION
      error.mockRestore()
      warn.mockRestore()
    }
  })

  test('an answer that a failed session takes the place of is given up: its stream ends', async () => {
    const ended: unknown[] = []
    const stream = () =>
      new ReadableStream({
        pull: (to) => to.enqueue(new TextEncoder().encode('a row\n')),
        cancel: (why) => void ended.push(why),
      })
    const handle = createHandler({
      manifest,
      routes: [
        {
          id: '/export',
          pattern: '/export',
          layouts: [],
          endpoint: {
            GET(ctx) {
              ctx.session.set('filter', 'x'.repeat(5000))
              return new Response(stream(), { headers: { 'X-Rows': 'many' } })
            },
          },
        },
      ],
      options: { session: { cookie: 'sid', secretEnv: 'FYRQO_TEST_SESSION' } },
    })
    const error = spyOn(console, 'error').mockImplementation(() => {})
    process.env.FYRQO_TEST_SESSION = KEY
    try {
      const res = await handle(new Request('http://localhost/export'))
      expect([res.status, res.headers.get('x-rows'), ended.length]).toEqual([500, null, 1])
    } finally {
      delete process.env.FYRQO_TEST_SESSION
      error.mockRestore()
    }
  })

  test('an answer with its cookie is for one visitor, whatever else says that caches may keep it', async () => {
    process.env.FYRQO_TEST_SESSION = KEY
    const cache = 'public, max-age=300, s-maxage=3600'
    const cdn = ['CDN-Cache-Control', 'Cloudflare-CDN-Cache-Control', 'Surrogate-Control']
    const page = (over: Partial<PageModule>): PageModule => ({
      default: () => new SSRNode('<p>news</p>') as never,
      ...over,
    })
    const leaves: Record<string, Partial<RouteDef>> = {
      '/config': { page: page({}) },
      '/own': { page: page({ cache }) },
      '/copy': { page: page({ revalidate: 60 }) },
      '/loader': {
        page: page({
          loader: (ctx) => {
            for (const name of ['Cache-Control', ...cdn]) ctx.setHeader(name, cache)
          },
        }),
      },
      '/api': {
        endpoint: { GET: () => new Response('news', { headers: { [cdn[0] ?? '']: cache } }) },
      },
    }
    const handle = createHandler({
      manifest,
      routes: Object.entries(leaves).map(([id, leaf]) => ({
        id,
        pattern: id,
        layouts: [],
        ...leaf,
      })),
      hooks: {
        handle: ({ ctx, resolve }) => {
          if (ctx.url.search) ctx.session.set('userId', 'u1')
          return resolve(ctx)
        },
      },
      options: {
        session: { cookie: 'sid', secretEnv: 'FYRQO_TEST_SESSION' },
        headers: [
          { path: '/', set: Object.fromEntries(cdn.map((name) => [name, cache])) },
          { path: '/config', set: { 'Cache-Control': cache } },
        ],
      },
    })
    try {
      for (const path of Object.keys(leaves)) {
        const said = async (search: string) => {
          const accept = path === '/api' ? '*/*' : 'text/html'
          const res = await handle(
            new Request(`http://localhost${path}${search}`, { headers: { accept } }),
          )
          return {
            cookie: res.headers.has('set-cookie'),
            cache: res.headers.get('cache-control')?.split(',')[0] ?? null,
            cdn: cdn.filter((name) => res.headers.has(name)),
          }
        }
        const everybody = { cookie: false, cache: path === '/api' ? null : 'public', cdn }
        expect([path, await said('')]).toEqual([path, everybody])
        expect([path, await said('?sign-in')]).toEqual([
          path,
          { cookie: true, cache: 'private', cdn: [] },
        ])
      }
    } finally {
      delete process.env.FYRQO_TEST_SESSION
    }
  })

  test('without app.session, ctx.session says how to turn it on', async () => {
    const res = await app(false)(new Request('http://localhost/me'))
    expect(res.status).toBe(500)
  })
})

describe("app.session.store: 'kv'", () => {
  const handle = createHandler({
    manifest: { islands: {}, loader: '' },
    routes: [
      {
        // What the store holds, through the app's own `ctx.kv`.
        id: '/peek',
        pattern: '/peek',
        layouts: [],
        endpoint: {
          GET: async (ctx) =>
            Response.json(await ctx.kv.get(`fyrqo:session:${ctx.url.searchParams.get('id')}`)),
          DELETE: async (ctx) => {
            await ctx.kv.delete(`fyrqo:session:${ctx.url.searchParams.get('id')}`)
            return new Response(null, { status: 204 })
          },
        },
      },
      {
        id: '/login',
        pattern: '/login',
        layouts: [],
        endpoint: {
          POST: async (ctx) => {
            await ctx.session.regenerate()
            ctx.session.set('userId', 'u1')
            return new Response('in')
          },
        },
      },
      {
        id: '/me',
        pattern: '/me',
        layouts: [],
        endpoint: {
          GET: (ctx) =>
            Response.json({ user: ctx.session.get('userId') ?? null, id: ctx.session.id }),
          DELETE: (ctx) => {
            ctx.session.destroy()
            return new Response('out')
          },
        },
      },
    ],
    options: {
      session: { cookie: 'sid', secretEnv: 'FYRQO_TEST_SESSION', store: 'kv' },
      builtins: [],
      trustedOrigins: [],
      dev: false,
    },
  })
  const env = { FYRQO_TEST_SESSION: KEY }
  const sidOf = (r: Response): string =>
    (r.headers.getSetCookie().find((c) => c.startsWith('sid=')) ?? '').split(';')[0] ?? ''
  const peek = async (id: string, method = 'GET') =>
    (await handle(new Request(`http://localhost/peek?id=${id}`, { method }), { env })).text()
  const me = async (sid: string) =>
    (await handle(new Request('http://localhost/me', { headers: { cookie: sid } }), { env })).json()

  test('only the id in the cookie; the data in ctx.kv, read back on the next request', async () => {
    const login = await handle(
      new Request('http://localhost/login', {
        method: 'POST',
        headers: { origin: 'http://localhost' },
      }),
      { env },
    )
    const sid = sidOf(login)
    const payload = await openSession(decodeURIComponent(sid.slice(4)), [KEY], 'sid')
    expect(payload).toMatchObject({ d: {}, s: 1 })
    expect(JSON.parse(await peek(payload?.i ?? ''))).toEqual({ userId: 'u1' })
    expect(await me(sid)).toEqual({ user: 'u1', id: payload?.i })
  })

  test('deleting the key ends the session on the server; destroy deletes it', async () => {
    const login = await handle(
      new Request('http://localhost/login', {
        method: 'POST',
        headers: { origin: 'http://localhost' },
      }),
      { env },
    )
    const sid = sidOf(login)
    const id = (await openSession(decodeURIComponent(sid.slice(4)), [KEY], 'sid'))?.i ?? ''
    await peek(id, 'DELETE')
    expect((await me(sid)).user).toBeNull()

    const again = sidOf(
      await handle(
        new Request('http://localhost/login', {
          method: 'POST',
          headers: { origin: 'http://localhost' },
        }),
        { env },
      ),
    )
    const next = (await openSession(decodeURIComponent(again.slice(4)), [KEY], 'sid'))?.i ?? ''
    const out = await handle(
      new Request('http://localhost/me', { method: 'DELETE', headers: { cookie: again } }),
      { env },
    )
    expect(out.headers.getSetCookie().some((c) => c.startsWith('sid=;'))).toBe(true)
    expect(JSON.parse(await peek(next))).toBeNull()
  })
})

describe('guards', () => {
  const manifest = { islands: {}, loader: '' }
  const seen: string[] = []
  const page = (name: string) => ({
    default: () => name,
    loader: () => {
      seen.push(`${name} loader`)
      return {}
    },
  })
  const handle = createHandler({
    manifest,
    routes: [
      {
        id: '/admin',
        pattern: '/admin',
        layouts: [
          {
            default: (p: { children?: unknown }) => String(p.children),
            guard: (ctx) => {
              seen.push('layout guard')
              if (ctx.url.searchParams.get('as') === 'guest') throw redirect('/login', 303)
            },
          },
        ],
        page: {
          ...page('admin'),
          guard: (ctx) => {
            seen.push('page guard')
            ctx.locals.user = 'ada'
            return ctx.url.searchParams.get('as') !== 'member'
          },
        },
      },
      {
        id: '/api/admin',
        pattern: '/api/admin',
        layouts: [],
        endpoint: {
          guard: (ctx) =>
            ctx.request.headers.get('x-key') === 'k' ||
            new Response('who are you', { status: 401 }),
          GET: (ctx) => Response.json({ ok: true, user: ctx.locals.user ?? null }),
        },
      },
    ],
  })
  const get = (path: string, headers: Record<string, string> = {}) =>
    handle(new Request(`http://localhost${path}`, { headers: { accept: 'text/html', ...headers } }))

  test('layout guards run first, then the page guard, then loaders', async () => {
    seen.length = 0
    const ok = await get('/admin')
    expect(ok.status).toBe(200)
    expect(seen).toEqual(['layout guard', 'page guard', 'admin loader'])
  })
  test('false is a 403 and no loader runs; a thrown redirect answers', async () => {
    seen.length = 0
    expect((await get('/admin?as=member')).status).toBe(403)
    expect(seen).toEqual(['layout guard', 'page guard'])
    const away = await get('/admin?as=guest')
    expect(away.status).toBe(303)
    expect(away.headers.get('location')).toBe('/login')
  })
  test('an endpoint guard may answer with its own response', async () => {
    const denied = await get('/api/admin', { accept: 'application/json' })
    expect(denied.status).toBe(401)
    expect(await denied.text()).toBe('who are you')
    const ok = await get('/api/admin', { accept: 'application/json', 'x-key': 'k' })
    expect(await ok.json()).toEqual({ ok: true, user: null })
  })
  test('guard never reaches the browser bundle', () => {
    expect(SERVER_EXPORTS.has('guard')).toBe(true)
  })
})

describe('CSP nonces', () => {
  test('securityRule holds the placeholder; nothing else changes without cspNonce', () => {
    const on = securityRule({ csp: true, cspNonce: true }, 'production', ["'sha256-x'"])
    expect(on.set['Content-Security-Policy']).toContain(
      "script-src 'self' 'sha256-x' 'nonce-{fyrqo}'",
    )
    const off = securityRule({ csp: true }, 'production', ["'sha256-x'"])
    expect(off.set['Content-Security-Policy']).not.toContain('nonce')
  })
  test('a fresh nonce per request, on Fyrqo scripts and ctx.nonce, never on the page markup', async () => {
    const rawPage = await load<PageModule>(
      'export default function P() { return <div innerHTML="<script>evil()</script>" /> }',
    )
    let seen: string | undefined
    const handle = createHandler({
      manifest: { islands: {}, loader: '', router: '/_fyrqo/fyrqo-router-x.js', build: 'b1' },
      routes: [
        {
          id: '/',
          pattern: '/',
          layouts: [],
          page: {
            // Raw markup of the page's own (`innerHTML`), even with a script in it.
            default: rawPage.default,
            loader: (ctx) => {
              seen = ctx.nonce
              return {}
            },
          },
        },
      ],
      options: {
        navigation: 'client',
        head: '<script src="https://cdn.example/a.js"></script>',
        headers: [securityRule({ csp: true, cspNonce: true }, 'production', [])],
        builtins: [],
        trustedOrigins: [],
      },
    })
    const get = async () => {
      const res = await handle(
        new Request('http://localhost/', { headers: { accept: 'text/html' } }),
      )
      const csp = res.headers.get('content-security-policy') ?? ''
      const nonce = /'nonce-([^']+)'/.exec(csp)?.[1] ?? ''
      return { nonce, body: await res.text() }
    }
    const a = await get()
    expect(a.nonce).toMatch(/^[A-Za-z0-9+/=]{22,}$/)
    expect(seen).toBe(a.nonce)
    expect(a.body).toContain(
      `<script nonce="${a.nonce}" type="module" src="/_fyrqo/fyrqo-router-x.js">`,
    )
    expect(a.body).toContain(`<script nonce="${a.nonce}" src="https://cdn.example/a.js">`)
    expect(a.body).toContain('<script>evil()</script>')
    const b = await get()
    expect(b.nonce).not.toBe(a.nonce)
  })
})
