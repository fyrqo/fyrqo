/**
 * `app` stores with `sync: true` across server instances (RFC 0016): two instances in one process, each with a
 * registry of its own, sharing one in-process broker.
 */
import { afterEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test'
import { STORES_KEY } from '#config/keys'
import { signal } from '#core'
import { memoryPubSub, type PubSub } from '#data'
import { defineStore, type StoreDefinition, useStore } from '../../src/store/index.ts'
import { decodeSync, encodeSync, later, storeSync } from '../../src/store/sync.ts'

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

/** One server instance: its own `app` stores, syncing through `broker` as `name`. */
function server(name: string, broker: PubSub | undefined) {
  const registry = { stores: new Map(), sync: storeSync(() => broker, name) }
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
