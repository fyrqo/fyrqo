/**
 * Requests of one visitor that change the stored session at the same time: each applies its own changes to the newest
 * data, a sign-in and a sign-out always happen, and a session that ended does not come back.
 */
import { afterEach, describe, expect, jest, spyOn, test } from 'bun:test'
import { WRITE_TURN_TIMEOUT } from '../../src/config/defaults.ts'
import {
  type LoadedSession,
  loadSession,
  memorySessionStore,
  openSession,
  type SessionStore,
  sessionConfig,
} from '../../src/server/session.ts'

const KEY = 'k'.repeat(32)
const config = sessionConfig({ cookie: 'sid' }, false)

/** A visitor with `values` in the session: `load` opens it as a request with the cookie does. */
async function visitor(
  values: Record<string, unknown>,
  store: SessionStore = memorySessionStore(),
) {
  const load = async (sid?: string): Promise<LoadedSession> =>
    loadSession(sid === undefined ? {} : { sid }, config, [KEY], undefined, store)
  const first = await load()
  for (const [key, value] of Object.entries(values)) first.session.set(key, value)
  const sid = sidOf(await first.commit())
  /** What a request with this cookie finds. */
  const stored = async (cookie = sid) => {
    const { session } = await load(cookie)
    return session.isNew ? null : ((await store.get(session.id)) ?? null)
  }
  return { load: (cookie = sid) => load(cookie), stored, store }
}
const sidOf = (line: string | null): string => line?.split(';')[0]?.slice(4) ?? ''

/** A store that gives the very object it keeps. */
function ownObjects(): SessionStore {
  const kept = new Map<string, Record<string, unknown>>()
  return {
    get: async (id) => kept.get(id) ?? null,
    set: async (id, data) => void kept.set(id, data),
    delete: async (id) => void kept.delete(id),
  }
}

describe('requests that change one session at the same time', () => {
  test('each keeps its own changes: values set, changed in place and deleted', async () => {
    const { load, stored } = await visitor({ cart: ['pen'], theme: 'dark', flash: 'hi' })
    const [a, b, c, d] = [await load(), await load(), await load(), await load()]
    a.session.set('a', 1)
    b.session.delete('flash')
    const cart = c.session.get('cart')
    if (Array.isArray(cart)) cart.push('ink')
    c.session.set('c', 3)
    d.session.set('theme', 'light')
    await Promise.all([a.commit(), b.commit(), c.commit(), d.commit()])
    expect(await stored()).toEqual({ cart: ['pen', 'ink'], theme: 'light', a: 1, c: 3 })
  })

  test('a store that gives its own objects learns of a change when it is written, not before', async () => {
    const { load, stored } = await visitor({ cart: ['pen'] }, ownObjects())
    const [signsIn, fails] = [await load(), await load()]
    await signsIn.session.regenerate()
    for (const { session } of [signsIn, fails]) {
      session.set('user', 'Ada')
      const cart = session.get('cart')
      if (Array.isArray(cart)) cart.push('ink')
    }
    expect(await stored()).toEqual({ cart: ['pen'] })
    const cookie = sidOf(await signsIn.commit())
    expect([await stored(cookie), await stored()]).toEqual([
      { cart: ['pen', 'ink'], user: 'Ada' },
      null,
    ])
  })

  test('a stored session is copied once a value that can change is read, not for a name', async () => {
    const { load } = await visitor({ user: 'Ada', cart: ['pen'], seen: ['home'] }, ownObjects())
    const parse = spyOn(JSON, 'parse')
    const copies = () => parse.mock.calls.filter(([text]) => text.includes('pen')).length
    try {
      const { session } = await load()
      expect([session.get('user'), copies()]).toEqual(['Ada', 0])
      const cart = session.get('cart')
      expect([cart, session.get('seen'), copies()]).toEqual([['pen'], ['home'], 1])
      expect(session.get('cart')).toBe(cart)
    } finally {
      parse.mockRestore()
    }
  })

  test('a key that one of them deletes stays deleted, though another has set it meanwhile', async () => {
    const { load, stored } = await visitor({ user: 'Ada' })
    const [adds, empties] = [await load(), await load()]
    adds.session.set('cart', ['pen'])
    await adds.commit()
    empties.session.delete('cart')
    empties.session.set('paid', true)
    await empties.commit()
    expect(await stored()).toEqual({ user: 'Ada', paid: true })
  })

  test('a sign-in gets its cookie and a new id, with the values of both; the old id ends', async () => {
    const { load, stored } = await visitor({ cart: ['pen'] })
    const [signsIn, adds] = [await load(), await load()]
    await signsIn.session.regenerate()
    signsIn.session.set('user', 'Ada')
    adds.session.set('coupon', 'X')
    await adds.commit()
    const cookie = sidOf(await signsIn.commit())
    expect(cookie).not.toBe('')
    expect(await stored(cookie)).toEqual({ cart: ['pen'], coupon: 'X', user: 'Ada' })
    expect(await stored()).toBeNull()
  })

  test('a sign-out ends the session whatever another has written; a slower change says that it is lost', async () => {
    const { load, stored } = await visitor({ user: 'Ada' })
    const [out, adds, slow, signsIn] = [await load(), await load(), await load(), await load()]
    adds.session.set('a', 1)
    await adds.commit()
    out.session.destroy()
    expect(await out.commit()).toContain('Max-Age=0')
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      slow.session.set('b', 2)
      await signsIn.session.regenerate()
      expect([await slow.commit(), await signsIn.commit()]).toEqual([null, null])
      expect(warn.mock.calls.flat().join()).toContain('another request ended the session')
      expect(warn).toHaveBeenCalledTimes(2)
    } finally {
      warn.mockRestore()
    }
    expect(await stored()).toBeNull()
  })

  test('of two sign-ins at the same moment each has a session, the later one nothing of the old', async () => {
    const { load, stored } = await visitor({ cart: ['pen'], role: 'guest' })
    // A double click: the browser drops the answer to the first and takes the second one's.
    const [first, second] = [await load(), await load()]
    for (const { session } of [first, second]) {
      await session.regenerate()
      session.set('user', 'Ada')
    }
    const [one, two] = [sidOf(await first.commit()), sidOf(await second.commit())]
    expect(await stored(one)).toEqual({ cart: ['pen'], role: 'guest', user: 'Ada' })
    expect(await stored(two)).toEqual({ user: 'Ada' })
    expect([two === one, await stored()]).toEqual([false, null])
  })

  test('a visitor who signed out stays signed out, though a slower request renews the session', async () => {
    const { load, stored } = await visitor({ cart: ['pen'] })
    const signsIn = await load()
    await signsIn.session.regenerate()
    signsIn.session.set('user', 'Ada')
    const cookie = sidOf(await signsIn.commit())
    const [out, slow] = [await load(cookie), await load(cookie)]
    await slow.session.regenerate()
    slow.session.set('role', 'admin')
    out.session.destroy()
    await out.commit()
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(await slow.commit()).toBeNull()
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
    }
    expect(await stored(cookie)).toBeNull()
  })

  test('a session begun after a sign-out has nothing of the old one', async () => {
    const { load, stored } = await visitor({ user: 'Ada' })
    const again = await load()
    again.session.destroy()
    again.session.set('theme', 'dark')
    const cookie = sidOf(await again.commit())
    expect([await stored(cookie), await stored()]).toEqual([{ theme: 'dark' }, null])
  })

  test('an old id whose end the store refuses at first is ended by the next try', async () => {
    const inner = memorySessionStore()
    let refusals = 1
    const { load, stored } = await visitor(
      { a: 1 },
      {
        ...inner,
        delete: async (id) => {
          if (refusals-- > 0) throw new Error('KV DELETE failed: 429 Too Many Requests')
          await inner.delete(id)
        },
      },
    )
    const signsIn = await load()
    await signsIn.session.regenerate()
    const cookie = sidOf(await signsIn.commit())
    expect([await stored(cookie), await stored()]).toEqual([{ a: 1 }, null])
    expect((await openSession(cookie, [KEY], 'sid'))?.i).toBe(signsIn.session.id)
  })
})

describe('a write that never ends', () => {
  afterEach(() => void jest.useRealTimers())

  test('keeps the other changes of that session waiting for a few seconds only', async () => {
    const inner = memorySessionStore()
    let hangs = false
    const { load, stored } = await visitor(
      { user: 'Ada' },
      {
        ...inner,
        set: (id, data, options) => (hangs ? new Promise(() => {}) : inner.set(id, data, options)),
      },
    )
    const [first, second] = [await load(), await load()]
    jest.useFakeTimers()
    hangs = true
    first.session.set('a', 1)
    void first.commit()
    const turn = () => crypto.subtle.digest('SHA-1', new Uint8Array(1))
    await turn()
    hangs = false
    second.session.set('b', 2)
    let done = false
    const written = Promise.resolve(second.commit()).then(() => {
      done = true
    })
    jest.advanceTimersByTime(WRITE_TURN_TIMEOUT - 100)
    await turn()
    expect(done).toBe(false)
    jest.advanceTimersByTime(200)
    await written
    jest.useRealTimers()
    expect(await stored()).toEqual({ user: 'Ada', b: 2 })
  })
})
