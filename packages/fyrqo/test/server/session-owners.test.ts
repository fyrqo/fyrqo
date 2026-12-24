/**
 * All sessions of a person (RFC 0045 §2), for sessions in the cookie, in `ctx.kv` and in a store of the app's own:
 * `regenerate({ owner })`, `regenerate({ others: 'end' })`, `destroy({ everywhere: true })` and `endSessions()`. The
 * Rust runtime is held to the same by `crates/fyrqo/tests/session_owners.rs`.
 */
import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { SESSION_CLOCK_SKEW } from '../../src/config/defaults/sessions.ts'
import { type KvStore, memoryKv } from '../../src/data/index.ts'
import { sqliteKv } from '../../src/data/sqlite.ts'
import type { RequestContext, RouteDef } from '../../src/router/index.ts'
import type { App } from '../../src/server/app-types.ts'
import {
  createHandler,
  endSessions,
  memorySessionStore,
  type SessionStore,
} from '../../src/server/index.ts'
import { openSession } from '../../src/server/session.ts'

const KEY = 'k'.repeat(32)
const env = { FYRQO_TEST_SESSION: KEY }
const real = Date.now
afterEach(() => {
  Date.now = real
})

/** A `ctx.kv` that outlives the process, as far as Fyrqo knows, with what was asked of it. */
function recording(inner: KvStore = memoryKv()) {
  const calls: string[] = []
  const ttls: (number | undefined)[] = []
  const failing = new Set<string>()
  /** What `get` waits for. */
  const held: { get: Promise<void> | undefined } = { get: undefined }
  const down = (op: string) => {
    if (failing.has(op)) throw new Error(`${op}: connection refused`)
  }
  const kv: KvStore = {
    async get(key) {
      calls.push(`get ${key}`)
      down('get')
      await held.get
      return inner.get(key)
    },
    async set(key, value, options) {
      calls.push(`set ${key}`)
      ttls.push(options?.ttl)
      down('set')
      await inner.set(key, value, options)
    },
    async delete(key) {
      calls.push(`delete ${key}`)
      await inner.delete(key)
    },
  }
  return { kv, calls, ttls, failing, held }
}

type Run = (ctx: RequestContext) => unknown
const post = (pattern: string, run: Run): RouteDef => ({
  id: pattern,
  pattern,
  layouts: [],
  endpoint: {
    POST: async (ctx) => {
      const said = await run(ctx)
      return Response.json(said ?? { user: ctx.session.get('user') ?? null })
    },
  },
})

/** What `/slow` waits for between reading its session and answering. */
let slow = Promise.resolve()

const signIn: Run = async (ctx) => {
  await ctx.session.regenerate({ owner: 'ann' })
  ctx.session.set('user', 'ann')
}
const routes = (more: RouteDef[] = []): RouteDef[] => [
  post('/in', signIn),
  post('/in-others', async (ctx) => {
    await ctx.session.regenerate({ owner: 'ann', others: 'end' })
    ctx.session.set('user', 'ann')
  }),
  post('/in-bob', async (ctx) => {
    await ctx.session.regenerate({ owner: 'bob' })
    ctx.session.set('user', 'bob')
  }),
  post('/in-nobody', async (ctx) => {
    await ctx.session.regenerate()
    ctx.session.set('user', 'ann')
  }),
  post('/me', () => undefined),
  post('/renew', (ctx) => ctx.session.regenerate()),
  post('/password', (ctx) => ctx.session.regenerate({ others: 'end' })),
  post('/out', (ctx) => ctx.session.destroy()),
  post('/out-everywhere', (ctx) => ctx.session.destroy({ everywhere: true })),
  post('/end-ann', (ctx) => endSessions(ctx, 'ann')),
  post('/slow-set', async (ctx) => {
    await slow
    ctx.session.set('late', true)
  }),
  post('/slow-renew', async (ctx) => {
    await slow
    await ctx.session.regenerate()
  }),
  post('/slow-password', async (ctx) => {
    await slow
    await ctx.session.regenerate({ others: 'end' })
  }),
  post('/slow-in', async (ctx) => {
    await slow
    await ctx.session.regenerate({ owner: 'ann' })
  }),
  post('/slow-in-others', async (ctx) => {
    await slow
    await ctx.session.regenerate({ owner: 'ann', others: 'end' })
  }),
  post('/slow-me', async () => {
    await slow
  }),
  ...more,
]

interface Options {
  kv?: KvStore | undefined
  store?: 'cookie' | 'kv' | SessionStore
  dev?: boolean
  more?: RouteDef[]
  session?: { maxAge?: number; idle?: number }
}
function app({ kv, store = 'cookie', dev = false, more, session }: Options) {
  const hooks: App['hooks'] = kv ? { drivers: { kv } } : {}
  return createHandler({
    manifest: { islands: {}, loader: '' },
    routes: routes(more),
    hooks,
    options: {
      session: { cookie: 'sid', secretEnv: 'FYRQO_TEST_SESSION', store, ...session },
      csrf: false,
      dev,
    },
  })
}

/** A browser: it keeps the session's cookie of each answer. */
function browser(handle: ReturnType<typeof app>, start = '') {
  let cookie = start
  const send = async (path: string) => {
    const response = await handle(
      new Request(`http://site.test${path}`, { method: 'POST', headers: cookie ? { cookie } : {} }),
      { env },
    )
    const line = response.headers.getSetCookie().find((c) => c.startsWith('sid='))
    if (line) cookie = line.includes('Max-Age=0') ? '' : (line.split(';')[0] ?? '')
    const body: { user?: string | null } | undefined =
      response.status === 200 ? await response.json() : undefined
    return { status: response.status, user: body?.user, line }
  }
  return {
    send,
    user: async () => (await send('/me')).user,
    get cookie() {
      return cookie
    },
  }
}
const kept = (cookie: string) => openSession(decodeURIComponent(cookie.slice(4)), [KEY], 'sid')
const quiet = () => {
  const said = spyOn(console, 'warn').mockImplementation(() => {})
  const errors = spyOn(console, 'error').mockImplementation(() => {})
  return {
    said,
    errors,
    [Symbol.dispose]() {
      said.mockRestore()
      errors.mockRestore()
    },
  }
}

describe.each([
  ['the cookie', () => 'cookie' as const],
  ['ctx.kv', () => 'kv' as const],
  ["a store of the app's own", () => memorySessionStore()],
])('sessions in %s', (_, store) => {
  const people = async (more: Options = {}) => {
    const rec = recording()
    const handle = app({ kv: rec.kv, store: store(), ...more })
    const [phone, laptop, bob] = [browser(handle), browser(handle), browser(handle)]
    await phone.send('/in')
    await laptop.send('/in')
    await bob.send('/in-bob')
    return { ...rec, handle, phone, laptop, bob }
  }

  test('signing out everywhere ends the sessions of that person, on every device, and of nobody else', async () => {
    const { phone, laptop, bob, handle } = await people()
    const copied = phone.cookie
    expect((await phone.send('/out-everywhere')).line).toStartWith('sid=; Max-Age=0')
    expect([await phone.user(), await laptop.user(), await bob.user()]).toEqual([null, null, 'bob'])
    expect(await browser(handle, copied).user()).toBeNull()
    // And a new sign-in is a session again, on one device.
    await laptop.send('/in')
    expect([await laptop.user(), await browser(handle, copied).user()]).toEqual(['ann', null])
  })

  test('after a new password this session stays, with its data, and the others end', async () => {
    const { phone, laptop, bob } = await people()
    const before = phone.cookie
    expect((await phone.send('/password')).status).toBe(200)
    expect(phone.cookie).not.toBe(before)
    expect([await phone.user(), await laptop.user(), await bob.user()]).toEqual([
      'ann',
      null,
      'bob',
    ])
    // Both at once, for a session that had no owner.
    const { phone: old, laptop: other } = await people()
    await old.send('/out')
    await old.send('/in-nobody')
    await old.send('/in-others')
    expect([await old.user(), await other.user()]).toEqual(['ann', null])
  })

  test('endSessions ends them from a request of somebody else, and where there is no request', async () => {
    const { phone, laptop, bob, kv, ttls } = await people({ session: { maxAge: 5000 } })
    await bob.send('/end-ann')
    expect([await phone.user(), await bob.user()]).toEqual([null, 'bob'])
    await phone.send('/in')
    // A job has the stores, and no session.
    await endSessions({ kv }, 'ann')
    expect([await phone.user(), await laptop.user()]).toEqual([null, null])
    expect(ttls.filter((ttl) => ttl === 5000 + SESSION_CLOCK_SKEW)).toHaveLength(2)
  })

  test('a later regenerate() keeps the owner, and destroy() drops it', async () => {
    const { phone, bob } = await people()
    await phone.send('/renew')
    expect(await phone.user()).toBe('ann')
    expect((await kept(phone.cookie))?.o).toBe('ann')
    await bob.send('/end-ann')
    expect(await phone.user()).toBeNull()
    await bob.send('/out')
    await bob.send('/in-nobody')
    expect(await kept(bob.cookie)).not.toHaveProperty('o')
  })

  test('a request that runs while the sessions end does not bring its own back', async () => {
    using log = quiet()
    const fails = ['/slow-password', '/slow-in', '/slow-in-others']
    for (const path of ['/slow-set', '/slow-renew', ...fails]) {
      const { phone, laptop, handle } = await people()
      let go = () => {}
      slow = new Promise((resolve) => {
        go = resolve
      })
      const late = browser(handle, laptop.cookie)
      const answer = late.send(path)
      await Bun.sleep(1)
      await phone.send('/password')
      go()
      const { line, status } = await answer
      expect([path, line, status]).toEqual([path, undefined, fails.includes(path) ? 500 : 200])
      expect([await late.user(), await laptop.user(), await phone.user()]).toEqual([
        null,
        null,
        'ann',
      ])
    }
    expect(log.said).toHaveBeenCalledWith(expect.stringContaining('the change is not kept'))
  })

  test('nor does the renewal of its cookie', async () => {
    const { phone, laptop, handle } = await people({ session: { idle: 400 } })
    Date.now = () => real() + 200_000
    let go = () => {}
    slow = new Promise((resolve) => {
      go = resolve
    })
    const late = browser(handle, laptop.cookie)
    const answer = late.send('/slow-me')
    await Bun.sleep(1)
    await phone.send('/out-everywhere')
    go()
    expect((await answer).line).toBeUndefined()
    expect(await late.user()).toBeNull()
    // One that did not end is renewed, with its owner.
    await phone.send('/in')
    Date.now = () => real() + 400_000
    expect((await phone.send('/me')).line).toStartWith('sid=v1.')
    expect((await kept(phone.cookie))?.o).toBe('ann')
    expect(await phone.user()).toBe('ann')
  })

  test('nor does the end of its life, by the clock of a server that is ahead', async () => {
    const { bob, handle } = await people({ session: { maxAge: 5000, idle: 5000 } })
    const tablet = browser(handle)
    // A server whose clock is ahead writes the session.
    Date.now = () => real() + 60_000
    await tablet.send('/in')
    Date.now = real
    await bob.send('/end-ann')
    Date.now = () => real() + 5_030_000
    expect(await tablet.user()).toBeNull()
  })

  test('two that keep only themselves at once: one session is left at most', async () => {
    const { phone, laptop } = await people()
    await Promise.all([phone.send('/password'), laptop.send('/password')])
    const users = [await phone.user(), await laptop.user()]
    expect(users.filter((user) => user === 'ann').length).toBeLessThanOrEqual(1)
  })

  test('a ctx.kv that fails fails the request: no ended session is taken for a live one', async () => {
    using _ = quiet()
    const { phone, laptop, failing, bob } = await people()
    await phone.send('/password')
    failing.add('get')
    expect([(await laptop.send('/me')).status, (await phone.send('/me')).status]).toEqual([
      500, 500,
    ])
    failing.clear()
    failing.add('set')
    for (const path of ['/out-everywhere', '/password', '/end-ann'])
      expect((await phone.send(path)).status).toBe(500)
    failing.clear()
    // Nothing was ended, and nobody was told that it was.
    expect([await phone.user(), await laptop.user(), await bob.user()]).toEqual([
      'ann',
      null,
      'bob',
    ])
  })
})

test('a session without an owner costs no look into ctx.kv, and its cookie has nothing new in it', async () => {
  const { kv, calls } = recording()
  const visitor = browser(app({ kv }))
  await visitor.send('/in-nobody')
  await visitor.send('/renew')
  expect(await visitor.user()).toBe('ann')
  await visitor.send('/out')
  expect(calls).toEqual([])
  await visitor.send('/in-nobody')
  expect(Object.keys((await kept(visitor.cookie)) ?? {})).toEqual(['i', 'd', 'c', 'a', 'r'])
})

test('a session with an owner costs one look, together with the read of its data', async () => {
  const { kv, calls, held } = recording()
  const visitor = browser(app({ kv, store: 'kv' }))
  await visitor.send('/in')
  const { i } = (await kept(visitor.cookie)) ?? {}
  calls.length = 0
  let go = () => {}
  held.get = new Promise((resolve) => {
    go = resolve
  })
  const answer = visitor.user()
  await Bun.sleep(1)
  // Both were asked before either answered.
  expect([...calls].sort()).toEqual([`get fyrqo:session-owner:ann`, `get fyrqo:session:${i}`])
  go()
  expect(await answer).toBe('ann')
  expect(calls).toHaveLength(2)
})

test('a sign-in at the moment the sessions end is ended too, or is one of its own', async () => {
  const { kv } = recording()
  const handle = app({ kv })
  const [phone, admin] = [browser(handle), browser(handle)]
  await Promise.all([phone.send('/in'), admin.send('/end-ann')])
  await phone.send('/in')
  expect(await phone.user()).toBe('ann')
})

test('without an owner nobody can say which sessions are the others: an error, and the session stays', async () => {
  using log = quiet()
  const { kv } = recording()
  const visitor = browser(app({ kv }))
  // Nobody is signed in, or not any more: nothing to end.
  expect((await visitor.send('/out-everywhere')).status).toBe(200)
  await visitor.send('/in-nobody')
  for (const path of ['/out-everywhere', '/password'])
    expect((await visitor.send(path)).status).toBe(500)
  expect(String(log.errors.mock.calls)).toContain('this session has no owner')
  expect(await visitor.user()).toBe('ann')
})

test('an owner is a text of 1 to 256 bytes', async () => {
  using _ = quiet()
  const given: unknown[] = [
    '',
    'x'.repeat(257),
    5,
    null,
    undefined,
    'é'.repeat(129),
    'é'.repeat(128),
  ]
  const { kv } = recording()
  const tries = given.map((owner, i) =>
    post(`/try-${i}`, async (ctx) => {
      ctx.session.set('user', 'ann')
      await Reflect.apply(ctx.session.regenerate, ctx.session, [{ owner }])
    }),
  )
  const handle = app({ kv, store: 'kv', more: tries })
  const answers: number[] = []
  for (const i of given.keys()) answers.push((await browser(handle).send(`/try-${i}`)).status)
  expect(answers).toEqual([500, 500, 500, 500, 500, 500, 200])
  for (const owner of given.slice(0, 6))
    expect(Reflect.apply(endSessions, undefined, [{ kv }, owner])).rejects.toThrow(
      '`owner` is a text of 1 to 256 bytes',
    )
})

describe('a ctx.kv in memory would forget which sessions ended', () => {
  test('in production `owner` is an error that says what to set, where the sessions outlive it', async () => {
    using log = quiet()
    const own: SessionStore = { get: async () => null, set: async () => {}, delete: async () => {} }
    for (const [store, kv] of [['cookie'], [own], ['cookie', sqliteKv()]] as const) {
      const visitor = browser(app({ store, kv }))
      expect((await visitor.send('/in')).status).toBe(500)
      expect((await visitor.send('/end-ann')).status).toBe(500)
    }
    expect(String(log.errors.mock.calls)).toContain('Set a stored driver (`data.kv`')
    // Sessions in the same memory end with it.
    for (const store of ['kv', memorySessionStore()] as const) {
      const visitor = browser(app({ store }))
      await visitor.send('/in')
      expect(await visitor.user()).toBe('ann')
      await visitor.send('/end-ann')
      expect(await visitor.user()).toBeNull()
    }
  })

  test('a session that has an owner from before is none there: nobody can say whether it ended', async () => {
    const { kv } = recording()
    const visitor = browser(app({ kv }))
    await visitor.send('/in')
    expect(await browser(app({}), visitor.cookie).user()).toBeNull()
  })

  test('in development it works, and the log says so once', async () => {
    using log = quiet()
    const handle = app({ dev: true })
    const [phone, laptop] = [browser(handle), browser(handle)]
    await phone.send('/in')
    await laptop.send('/in')
    await phone.send('/password')
    expect([await phone.user(), await laptop.user()]).toEqual(['ann', null])
    const told = log.said.mock.calls.filter(([m]) => String(m).includes('Outside development'))
    expect(told).toHaveLength(1)
  })
})
