/**
 * `app` stores with `sync: true` across server instances (RFC 0016): two instances in one process, each with a
 * registry of its own, sharing one in-process broker.
 */
import { afterEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test'
import { STORES_KEY } from '#config/keys'
import { signal } from '#core'
import { memoryPubSub, type PubSub } from '#data'
import { defineStore, type StoreDefinition, useStore } from '../../src/store/index.ts'
import {
  decodeSync,
  encodeSync,
  later,
  storeSync,
  type WorkerStores,
  workerStores,
} from '../../src/store/sync.ts'

const flags = defineStore(
  'flags',
  () => ({ on: signal(false), label: signal('a'), since: signal(new Date(0)) }),
  { scope: 'app', sync: true },
)

/** A broker that counts what goes through it, and its subscribers. */
function counting() {
  const inner = memoryPubSub()
  const sent: string[] = []
  let subscribers = 0
  const broker: PubSub = {
    publish: (topic, message) => {
      sent.push(message)
      return inner.publish(topic, message)
    },
    subscribe: (topic, handler) => {
      subscribers++
      const stop = inner.subscribe(topic, handler)
      return () => {
        subscribers--
        stop()
      }
    },
  }
  return { broker, sent, subscribers: () => subscribers }
}

/** One server instance: its own `app` stores, syncing through `broker` as `name`, or as one of several workers. */
function server(name: string, broker: PubSub | undefined, near?: WorkerStores) {
  const registry = {
    stores: new Map(),
    sync: storeSync(
      () => broker,
      name,
      () => near,
    ),
  }
  return <T extends object>(def: StoreDefinition<T>, key?: string) => {
    const before: unknown = Reflect.get(globalThis, STORES_KEY)
    // On the server: a browser test file run before this one may have left a `document`.
    const doc = Object.getOwnPropertyDescriptor(globalThis, 'document')
    if (doc) Reflect.deleteProperty(globalThis, 'document')
    Reflect.set(globalThis, STORES_KEY, registry)
    try {
      return useStore(def, key === undefined ? {} : { key })
    } finally {
      Reflect.set(globalThis, STORES_KEY, before)
      if (doc) Reflect.defineProperty(globalThis, 'document', doc)
    }
  }
}

/** Lets the broker deliver (a microtask) and the handlers run. */
const delivered = () => new Promise((r) => setTimeout(r, 0))

afterEach(() => setSystemTime())

describe('two instances sharing a broker', () => {
  test('a change on one reaches the other, and is not sent back', async () => {
    const { broker, sent } = counting()
    const a = server('a', broker)(flags)
    const b = server('b', broker)(flags)
    a.on.value = true
    a.since.value = new Date(5)
    await delivered()
    expect(b.on.value).toBe(true)
    // The typed form: a `Date` arrives as a `Date`.
    expect(b.since.value).toEqual(new Date(5))
    // Two changes of `a`, and nothing from `b`, which only applied them.
    expect(sent.length).toBe(2)
    expect(sent.map((m) => decodeSync(m)?.i)).toEqual(['a', 'a'])
    // Only the fields that changed travel.
    expect(Object.keys(decodeSync(sent[0] ?? '')?.d ?? {})).toEqual(['on'])
    expect(a.on.value).toBe(true)
  })

  test('a batch is one message', async () => {
    const { broker, sent } = counting()
    const a = server('a', broker)(flags)
    const b = server('b', broker)(flags)
    a.$patch({ on: true, label: 'two' })
    await delivered()
    expect(sent.length).toBe(1)
    expect([b.on.value, b.label.value]).toEqual([true, 'two'])
  })

  test('two writes at once: the later time wins on both, and the instance id decides a tie', async () => {
    const { broker } = counting()
    const a = server('a', broker)(flags)
    const b = server('b', broker)(flags)
    // The same millisecond: `b` > `a`.
    setSystemTime(new Date(1_000))
    a.label.value = 'from a'
    b.label.value = 'from b'
    await delivered()
    expect([a.label.value, b.label.value]).toEqual(['from b', 'from b'])
    // `a` writes later than `b`, though both before hearing of the other: `a` wins, on both.
    setSystemTime(new Date(5_000))
    b.label.value = 'b, earlier'
    setSystemTime(new Date(9_000))
    a.label.value = 'a, later'
    await delivered()
    expect([a.label.value, b.label.value]).toEqual(['a, later', 'a, later'])
    // A change made after hearing of another is later than it, whatever the clocks say.
    setSystemTime(new Date(1))
    b.label.value = 'b, after hearing'
    await delivered()
    expect([a.label.value, b.label.value]).toEqual(['b, after hearing', 'b, after hearing'])
  })

  test('fields are decided one by one', async () => {
    const { broker } = counting()
    const a = server('a', broker)(flags)
    const b = server('b', broker)(flags)
    setSystemTime(new Date(1_000))
    a.on.value = true
    b.label.value = 'b'
    await delivered()
    expect([a.on.value, a.label.value]).toEqual([true, 'b'])
    expect([b.on.value, b.label.value]).toEqual([true, 'b'])
  })

  test('$dispose unsubscribes: nothing more arrives, nothing more is sent', async () => {
    const { broker, sent, subscribers } = counting()
    const a = server('a', broker)(flags)
    const b = server('b', broker)(flags)
    expect(subscribers()).toBe(2)
    a.$dispose()
    expect(subscribers()).toBe(1)
    b.label.value = 'after'
    a.on.value = true
    await delivered()
    expect(a.label.value).toBe('a')
    expect(sent.map((m) => decodeSync(m)?.i)).toEqual(['b'])
  })

  test('a keyed instance syncs with the same key only', async () => {
    const { broker } = counting()
    const ax = server('a', broker)(flags, 'x')
    const b = server('b', broker)
    const bx = b(flags, 'x')
    const by = b(flags, 'y')
    ax.on.value = true
    await delivered()
    expect([bx.on.value, by.on.value]).toEqual([true, false])
  })

  test('with an async schema a change that arrived is not sent back, and a later one stays', async () => {
    const { broker, sent } = counting()
    const checked = defineStore('checked', () => ({ on: signal(false), label: signal('a') }), {
      scope: 'app',
      sync: true,
      schema: {
        '~standard': {
          version: 1,
          vendor: 'test',
          validate: (value) => Bun.sleep(5).then(() => ({ value: Object(value) })),
        },
      },
    })
    const a = server('a', broker)(checked)
    const b = server('b', broker)(checked)
    a.$patch({ on: true, label: 'from a' })
    await delivered()
    // While `b` checks what arrived, a request there changes one of the fields.
    b.label.value = 'from b'
    await Bun.sleep(30)
    expect(sent.map((m) => decodeSync(m)?.i)).toEqual(['a', 'b'])
    expect(b.$snapshot()).toEqual({ on: true, label: 'from b' })
    expect(a.$snapshot()).toEqual({ on: true, label: 'from b' })
  })

  test('the saved copy a new instance reads is not sent to the others as its change', async () => {
    const { broker, sent } = counting()
    let copy: unknown
    const saved = defineStore('saved', () => ({ n: signal(0), label: signal('') }), {
      scope: 'app',
      sync: true,
      persist: {
        debounce: 20,
        storage: {
          get: () => Bun.sleep(5).then(() => copy),
          set: async (_key, value) => {
            await Bun.sleep(5)
            copy = value
          },
          remove: () => {},
        },
      },
    })
    const a = server('a', broker)(saved)
    await a.$ready
    a.$patch({ n: 1, label: 'first' })
    await Bun.sleep(60)
    // A newer change, not saved yet, and then another instance starts from the copy.
    a.n.value = 2
    await delivered()
    const b = server('b', broker)(saved)
    await b.$ready
    expect(b.$snapshot()).toEqual({ n: 1, label: 'first' })
    await Bun.sleep(60)
    expect(a.$snapshot()).toEqual({ n: 2, label: 'first' })
    expect(sent.map((m) => decodeSync(m)?.i)).toEqual(['a', 'a'])
    // What is changed there is its own.
    b.n.value = 3
    await delivered()
    expect([a.n.value, sent.length]).toEqual([3, 3])
  })

  test('messages of another version, another format or its own instance are ignored', async () => {
    const { broker } = counting()
    const b = server('b', broker)(flags)
    const send = (text: string) => broker.publish('fyrqo:store:flags', text)
    await send(encodeSync({ i: 'a', t: 1, v: 2, d: { label: 'v2' } }))
    await send(encodeSync({ i: 'b', t: 1, v: 1, d: { label: 'echo' } }))
    await send('{"f":2,"i":"a","t":1,"v":1,"d":[{"label":1},"f2"]}')
    await send('not json')
    await send(encodeSync({ i: 'a', t: 1, v: 1, d: { label: 'ok', unknown: 1 } }))
    await delivered()
    expect(b.label.value).toBe('ok')
    expect(b.$snapshot()).not.toHaveProperty('unknown')
  })
})

describe('the workers of one machine', () => {
  /** Workers that hear each other at once, with what they sent and when. */
  function machine(count: number) {
    const sent: string[] = []
    const times: number[] = []
    const all: WorkerStores[] = Array.from({ length: count }, (_, i) =>
      workerStores(async (changes) => {
        sent.push(changes)
        times.push(performance.now())
        for (const [k, other] of all.entries()) if (k !== i) other.take(changes)
      }),
    )
    return { sent, times, all, use: all.map((near, i) => server(`w${i}`, undefined, near)) }
  }
  const sale = defineStore('sale', () => ({ on: signal(true), seen: signal(0) }), { scope: 'app' })
  const [first, second, third] = [0, 1, 2]
  const at = <T>(list: readonly T[], i: number): T => {
    const found = list[i]
    if (found === undefined) throw new Error(`none at ${i}`)
    return found
  }

  test('an `app` store is one in all of them, with nothing set, also where it is made later', async () => {
    const { use, all } = machine(3)
    const a = at(use, first)(sale)
    const b = at(use, second)(sale)
    a.on.value = false
    await delivered()
    expect(b.on.value).toBe(false)
    b.seen.value = 7
    await delivered()
    expect(a.seen.value).toBe(7)
    // This worker has not rendered a page with the store yet.
    const c = at(use, third)(sale)
    expect(c.$snapshot()).toEqual({ on: false, seen: 7 })
    // A worker that starts in place of another asks one that is there.
    const late = workerStores(async () => {})
    late.take(at(all, second).state())
    expect(server('late', undefined, late)(sale).$snapshot()).toEqual({ on: false, seen: 7 })
    late.take('')
  })

  test('a store that changes at every request sends its first change at once, and then a few', async () => {
    const { use, sent } = machine(2)
    const a = at(use, first)(sale)
    const b = at(use, second)(sale)
    for (let i = 1; i <= 1000; i++) a.seen.value = i
    await delivered()
    expect(sent).toHaveLength(1)
    expect(b.seen.value).toBe(1)
    // Changed in the meantime by the other: the later change of each field stays.
    b.on.value = false
    a.seen.value = 1001
    await Bun.sleep(120)
    expect(sent.length).toBeLessThan(5)
    expect([a.$snapshot(), b.$snapshot()]).toEqual([
      { on: false, seen: 1001 },
      { on: false, seen: 1001 },
    ])
  })

  test('stores with a key, another one at every request, share their messages', async () => {
    const { use, sent, times } = machine(2)
    const seen = defineStore('seen', () => ({ at: signal(0) }), { scope: 'app' })
    // What one request changes goes at once.
    for (const key of ['a', 'b']) at(use, first)(seen, key).at.value = 1
    await delivered()
    expect(sent).toHaveLength(1)
    for (const key of ['a', 'b']) expect(at(use, second)(seen, key).at.value).toBe(1)
    for (let n = 1; n <= 50; n++) {
      at(use, first)(seen, `visitor-${n}`).at.value = n
      await Bun.sleep(1)
    }
    await Bun.sleep(30)
    expect(times.length).toBeGreaterThan(2)
    for (const [i, time] of times.entries()) expect(time - (times[i - 1] ?? 0)).toBeGreaterThan(5)
    for (const n of [1, 50]) expect(at(use, second)(seen, `visitor-${n}`).at.value).toBe(n)
  })

  test('`sync: false` keeps a store in its worker', async () => {
    const { use, sent } = machine(2)
    const own = defineStore('own', () => ({ n: signal(0) }), { scope: 'app', sync: false })
    at(use, first)(own).n.value = 1
    await delivered()
    expect(at(use, second)(own).n.value).toBe(0)
    expect(sent).toEqual([])
  })

  test('what no message can carry, or is large, stays in its worker with one warning; the rest goes on', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    const error = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const { use, sent } = machine(2)
      const shop = defineStore(
        'shop',
        () => ({
          close: signal<unknown>(undefined),
          catalog: signal(['']),
          open: signal(true),
        }),
        { scope: 'app' },
      )
      const a = at(use, first)(shop)
      const b = at(use, second)(shop)
      a.$patch({ close: () => {}, catalog: ['x'.repeat(70_000)], open: false })
      await delivered()
      expect(b.$snapshot()).toMatchObject({ catalog: [''], open: false })
      await Bun.sleep(60)
      a.$patch({ close: () => {}, catalog: ['small'], open: true })
      await delivered()
      expect(b.$snapshot()).toMatchObject({ catalog: [''], open: true })
      b.catalog.value = ['its own']
      await delivered()
      expect(a.catalog.value).toEqual(['small'])
      expect(sent.every((text) => text.length < 200)).toBe(true)
      const said = warn.mock.calls.map(([text]) => String(text))
      expect(said).toHaveLength(2)
      expect(said[0]).toContain(
        "store 'shop': `close` can't be sent (a function can't be serialized",
      )
      expect(said[1]).toContain("store 'shop': `catalog` is larger than 64 KB")
      expect(said[1]).toContain('`sync: false`')
      expect(error).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
      error.mockRestore()
    }
  })

  test('an instance of a class stays where it was made: the others would get what its `toJSON` writes', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      class Money {
        constructor(readonly cents: number) {}
        toJSON() {
          return (this.cents / 100).toFixed(2)
        }
      }
      const prices = defineStore(
        'prices',
        () => ({
          base: signal(new Money(100)),
          list: signal<unknown[]>([]),
          at: signal(new Date(0)),
        }),
        { scope: 'app' },
      )
      const { use } = machine(2)
      const a = at(use, first)(prices)
      const b = at(use, second)(prices)
      a.$patch({ base: new Money(250), list: [{ price: new Money(1) }], at: new Date(1) })
      await delivered()
      expect(b.base.value).toEqual(new Money(100))
      expect(b.base.value).toBeInstanceOf(Money)
      expect(b.list.value).toEqual([])
      expect(b.at.value).toEqual(new Date(1))
      const said = warn.mock.calls.map(([text]) => String(text))
      expect(said[0]).toContain("store 'prices': `base` can't be sent (a Money (a class) can't be")
      expect(said[1]).toContain('at .list[0].price')
      expect(said).toHaveLength(2)
    } finally {
      warn.mockRestore()
    }
  })

  test('`sync: true` goes through the broker, else to the workers, and says that this is not every server', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const asked = defineStore('asked', () => ({ n: signal('') }), { scope: 'app', sync: true })
      const { all, sent } = machine(2)
      const { broker, sent: published } = counting()
      const a = server('a', broker, all[first])(asked)
      const b = server('b', broker, all[second])(asked)
      a.n.value = 'x'.repeat(70_000)
      await delivered()
      expect(b.n.value).toHaveLength(70_000)
      expect([published.length, sent.length]).toEqual([1, 0])
      expect(warn).not.toHaveBeenCalled()
      const { use } = machine(2)
      at(use, first)(asked).n.value = 'y'.repeat(70_000)
      await delivered()
      expect(at(use, second)(asked).n.value).toHaveLength(70_000)
      expect(warn).toHaveBeenCalledTimes(1)
      expect(String(warn.mock.calls[0]?.[0])).toContain('only the workers of this machine share it')
    } finally {
      warn.mockRestore()
    }
  })

  test('a worker keeps the changes of a bounded number of stores', () => {
    const stores = workerStores(async () => {})
    const changed = Array.from({ length: 1500 }, (_, i) => [
      `fyrqo:store:${i}`,
      encodeSync({ t: i, i: 'w', v: 0, d: { n: i } }),
    ])
    stores.take(JSON.stringify(changed))
    const kept: [string][] = JSON.parse(stores.state())
    expect(kept).toHaveLength(1000)
    expect(kept.at(-1)?.[0]).toBe('fyrqo:store:1499')
  })
})

test('without an adapter it warns once, and the store stays per instance', () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const a = server('a', undefined)(flags)
    a.on.value = true
    server('b', undefined)(flags)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]?.[0])).toContain('drivers.pubsub')
    expect(a.on.value).toBe(true)
  } finally {
    warn.mockRestore()
  }
})

test('`sync` on a store that is not `app` warns, and does nothing', () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  const { broker, subscribers } = counting()
  try {
    const perRequest = defineStore('per-request', () => ({ n: signal(0) }), { sync: true })
    server('a', broker)(perRequest)
    expect(subscribers()).toBe(0)
    expect(String(warn.mock.calls[0]?.[0])).toContain("store 'per-request'")
  } finally {
    warn.mockRestore()
  }
})

test('the conflict order: time first, then the instance id', () => {
  expect(later({ t: 2, i: 'a' }, { t: 1, i: 'b' })).toBe(true)
  expect(later({ t: 1, i: 'b' }, { t: 1, i: 'a' })).toBe(true)
  expect(later({ t: 1, i: 'a' }, { t: 1, i: 'a' })).toBe(false)
  expect(later({ t: 0, i: '' }, undefined)).toBe(true)
})

test('starting the server makes no random value: a Worker forbids it in global scope', () => {
  // `createHandler` runs in a Worker's global scope, where `crypto.getRandomValues` throws; the instance id is made
  // when a `sync` store first needs it.
  const random = spyOn(crypto, 'getRandomValues')
  try {
    storeSync(() => undefined)
    expect(random).not.toHaveBeenCalled()
  } finally {
    random.mockRestore()
  }
})
