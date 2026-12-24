/**
 * What a store saves and what it takes from its saved copy, the server, other tabs and a page the browser kept: none
 * of that is an edit of the visitor, and no edit of the visitor is lost to it.
 */
import '../dom/setup.ts'

import { describe, expect, test } from 'bun:test'
import { isRecord } from '#config/guards'
import { STORES_KEY } from '#config/keys'
import { deserialize, stringify } from '#config/serial'
import type { StandardSchemaV1 } from '#config/standard-schema'
import { createRoot, effect, signal } from '#core'
import type { StorageDriver, StoreOptions } from '../../src/store/index.ts'
import { defineStore, history, memoryStorage, useStore, webStorage } from '../../src/store/index.ts'

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
let n = 0
const uid = (name: string) => `${name}-${n++}`

/** The fields of a saved copy. */
const fieldsOf = (copy: unknown): Record<string, unknown> => {
  const d = deserialize(Reflect.get(Object(copy), 'd'))
  return isRecord(d) ? d : {}
}
/** A saved copy written at `w`. */
const copyOf = (d: Record<string, unknown>, w = Date.now()): unknown => ({
  v: 1,
  f: 1,
  w,
  d: JSON.parse(stringify(d)),
})

interface Item {
  id: number
}
type Doc = { title: unknown; body: unknown; items: unknown }
type Persist = Exclude<StoreOptions<Doc>['persist'], true | undefined>

/** One tab's store: tabs share the storage and the channel by `persist.key`. */
const doc = (options: StoreOptions<Doc>, id = uid('tab')) =>
  useStore(
    defineStore(
      id,
      () => ({ title: signal(''), body: signal(''), items: signal<Item[]>([]) }),
      options,
    ),
  )

/** A schema that takes everything, and answers after 10 ms, or after the first of `times`, then the next. */
const slowSchema = (...times: number[]): StandardSchemaV1<unknown, Record<string, unknown>> => ({
  '~standard': {
    version: 1,
    vendor: 'test',
    validate: (value) => Bun.sleep(times.shift() ?? 10).then(() => ({ value: Object(value) })),
  },
})

/** Runs `fn` on a page whose server put `state` in it. */
async function onPageWith(state: Record<string, unknown>, fn: () => Promise<void>): Promise<void> {
  const el = document.createElement('script')
  el.id = 'fyrqo-state'
  el.type = 'application/json'
  el.textContent = stringify(state)
  document.body.append(el)
  Reflect.deleteProperty(globalThis, STORES_KEY)
  try {
    await fn()
  } finally {
    el.remove()
    Reflect.deleteProperty(globalThis, STORES_KEY)
  }
}

/** Runs `fn` with what the page reports (`reportError`) caught. */
async function reported(fn: (errors: string[]) => Promise<void>): Promise<void> {
  const errors: string[] = []
  const original = globalThis.reportError
  globalThis.reportError = (e) => void errors.push(String(e))
  try {
    await fn(errors)
  } finally {
    globalThis.reportError = original
  }
}

/** The values `read` had, one after the other, until `stop` is called. */
function watched<T>(read: () => T): { seen: T[]; stop: () => void } {
  const seen: T[] = []
  const stop = createRoot((end) => {
    effect(() => void seen.push(read()))
    return end
  })
  return { seen, stop }
}

/** A driver that notes each write, and answers after `ms`. */
function recorded(ms = 0, first?: unknown) {
  const writes: Record<string, unknown>[] = []
  let copy = first
  const answer = <T>(value: T): T | Promise<T> => (ms ? Bun.sleep(ms).then(() => value) : value)
  const driver: StorageDriver = {
    get: () => answer(copy),
    set: (_key, value) => {
      writes.push(fieldsOf(value))
      copy = value
      return answer(undefined)
    },
    remove: () => {
      copy = undefined
      return answer(undefined)
    },
  }
  return { driver, writes, saved: () => (copy === undefined ? undefined : fieldsOf(copy)) }
}

/** The page comes back from the browser's back/forward cache, or is shown for the first time. */
const shown = (persisted: boolean): void => {
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }))
}

describe('what arrives from outside is no edit', () => {
  test('a tab that takes a change from another writes nothing and sends nothing', async () => {
    const key = uid('one-way')
    const [mine, theirs] = [recorded(), recorded()]
    const heard: unknown[] = []
    const channel = new BroadcastChannel(key)
    channel.onmessage = (e) => heard.push(e.data.d)
    const a = doc({ persist: { key, storage: mine.driver } })
    const b = doc({ persist: { key, storage: theirs.driver } })
    // A list: what the store then holds is an object of its own, not the one that was sent.
    a.items.value = [{ id: 1 }]
    await tick(40)
    expect(b.items.value).toEqual([{ id: 1 }])
    expect([mine.writes.length, theirs.writes.length]).toEqual([1, 0])
    expect(heard).toEqual([{ items: [{ id: 1 }] }])
    channel.close()
  })

  test('five quick additions end as five, with a second tab whose timers run late', async () => {
    const key = uid('cart')
    const front = doc({ persist: { key } })
    // Browsers run the timers of a tab in the background once per second.
    const behind = doc({ persist: { key, debounce: 50 } })
    for (let id = 1; id <= 5; id++) {
      front.items.update((all) => [...all, { id }])
      await tick(15)
      expect(front.items.value.length).toBe(id)
    }
    await tick(120)
    const five = [1, 2, 3, 4, 5].map((id) => ({ id }))
    expect(front.items.value).toEqual(five)
    expect(behind.items.value).toEqual(five)
    expect(fieldsOf(webStorage('local').get(key)).items).toEqual(five)
  })

  test('a page that only shows the saved copy does not write it again', async () => {
    for (const ms of [0, 5]) {
      const { driver, writes } = recorded(ms, copyOf({ title: 'Trip', items: [{ id: 1 }] }))
      const store = doc({ persist: { storage: driver } })
      await store.$ready
      expect(store.$snapshot()).toEqual({ title: 'Trip', body: '', items: [{ id: 1 }] })
      await tick(20)
      expect(writes).toEqual([])
    }
  })

  test('the saved copy is no step to undo, whenever it arrives', async () => {
    for (const ms of [0, 5]) {
      const { driver, writes } = recorded(ms, copyOf({ body: 'My long note' }))
      const store = doc({ persist: { storage: driver }, history: history({ groupMs: 0 }) })
      await store.$ready
      expect(store.$canUndo.value).toBe(false)
      store.$undo()
      expect(store.body.value).toBe('My long note')
      store.body.value = 'My long note, and more'
      store.$undo()
      expect(store.body.value).toBe('My long note')
      expect(store.$canUndo.value).toBe(false)
      await tick(30)
      // The edit and its undo, never an empty note.
      expect(writes.map((w) => w.body)).not.toContain('')
    }
  })

  test("undo takes back this tab's change and leaves another tab's", async () => {
    const key = uid('two-writers')
    const options = { persist: { key }, history: history({ groupMs: 0 }) }
    const [a, b] = [doc(options), doc(options)]
    a.title.value = 'Report'
    await tick(20)
    b.body.value = 'Two pages'
    await tick(20)
    a.$undo()
    await tick(20)
    const both = { title: '', body: 'Two pages', items: [] }
    expect([a.$snapshot(), b.$snapshot()]).toEqual([both, both])
    expect(fieldsOf(webStorage('local').get(key))).toEqual(both)
    // The other tab undoes what it did, and the first puts its own back.
    b.$undo()
    await tick(20)
    a.$redo()
    await tick(20)
    expect(a.$snapshot()).toEqual({ title: 'Report', body: '', items: [] })
    expect(b.$snapshot()).toEqual({ title: 'Report', body: '', items: [] })
  })

  test("a step that another tab's change came into keeps to its own fields", async () => {
    const key = uid('one-step')
    const a = doc({ persist: { key }, history: history({ groupMs: 10_000 }) })
    const b = doc({ persist: { key } })
    a.title.value = 'R'
    await tick(20)
    b.body.value = 'Two pages'
    await tick(20)
    // Still the same step: typed within `groupMs`.
    a.title.value = 'Re'
    a.$undo()
    expect(a.$snapshot()).toEqual({ title: '', body: 'Two pages', items: [] })
    a.$redo()
    expect(a.$snapshot()).toEqual({ title: 'Re', body: 'Two pages', items: [] })
  })

  test('a field that holds NaN is no edit either', async () => {
    const key = uid('nan')
    const { driver, writes } = recorded(0, copyOf({ title: Number.NaN }))
    const heard: unknown[] = []
    const channel = new BroadcastChannel(key)
    channel.onmessage = (e) => heard.push(e.data.d)
    const store = doc({ persist: { key, storage: driver } })
    await tick(20)
    expect(writes).toEqual([])
    store.body.value = 'Typed'
    await tick(20)
    expect([writes.length, heard]).toEqual([1, [{ body: 'Typed' }]])
    channel.close()
  })
})

describe('an async schema', () => {
  test('a field changed while the saved copy is checked stays, and the rest is not lost', async () => {
    const { driver, writes } = recorded(0, copyOf({ title: 'Saved', body: 'Saved' }))
    const store = doc({ persist: { storage: driver }, schema: slowSchema() })
    store.title.value = 'Typed'
    await store.$ready
    expect(store.$snapshot()).toEqual({ title: 'Typed', body: 'Saved', items: [] })
    // `$ready` waits for the check: what the copy brought is where the store started.
    expect(store.$changes()).toEqual({ title: { from: '', to: 'Typed' } })
    await tick(20)
    // Written once, when the copy was in: a write before it would have replaced it.
    expect(writes).toEqual([{ title: 'Typed', body: 'Saved', items: [] }])
  })

  test("the server's data is no edit: not saved, not sent, no unsaved change", async () => {
    const id = uid('page')
    await onPageWith({ [id]: { title: 'Server', items: [{ id: 1 }] } }, async () => {
      const { driver, writes } = recorded()
      const heard: unknown[] = []
      const channel = new BroadcastChannel(id)
      channel.onmessage = (e) => heard.push(e.data.d)
      const store = doc({ schema: slowSchema(), persist: { key: id, storage: driver } }, id)
      const dirty = watched(() => store.$dirty.value)
      await store.$ready
      expect(store.$snapshot()).toEqual({ title: 'Server', body: '', items: [{ id: 1 }] })
      await tick(30)
      expect([writes, heard, dirty.seen]).toEqual([[], [], [false]])
      dirty.stop()
      channel.close()
    })
  })

  test("without a saved copy `$ready` waits for the server's data too", async () => {
    const id = uid('page')
    await onPageWith({ [id]: { title: 'Server' } }, async () => {
      const store = doc({ schema: slowSchema() }, id)
      expect(store.$hydrated.value).toBe(false)
      store.body.value = 'Typed'
      await store.$ready
      expect(store.$snapshot()).toEqual({ title: 'Server', body: 'Typed', items: [] })
      expect(store.$changes()).toEqual({ body: { from: '', to: 'Typed' } })
    })
  })

  test("the saved copy replaces the server's data, from every storage", async () => {
    for (const ms of [0, 5]) {
      const id = uid('page')
      await onPageWith({ [id]: { title: 'Server', body: 'Server' } }, async () => {
        const { driver, writes } = recorded(ms, copyOf({ title: 'Saved' }))
        const store = doc({ schema: slowSchema(), persist: { storage: driver } }, id)
        await store.$ready
        await tick(20)
        expect(store.$snapshot()).toEqual({ title: 'Saved', body: 'Server', items: [] })
        expect([store.$dirty.value, writes]).toEqual([false, []])
      })
    }
  })

  test('of two quick changes in another tab the last one stays, whichever is checked first', async () => {
    for (const times of [
      [20, 20],
      [40, 5],
    ]) {
      const key = uid('quick')
      const a = doc({ persist: { key } })
      const b = doc({ persist: { key }, schema: slowSchema(...times) })
      a.title.value = 'One'
      await tick()
      a.title.value = 'One, two'
      await tick(80)
      expect([a.title.value, b.title.value]).toEqual(['One, two', 'One, two'])
    }
  })

  test("another tab's older change is in the copy this tab writes again", async () => {
    const key = uid('older')
    const { driver, saved } = recorded()
    const store = doc({ persist: { key, storage: driver }, schema: slowSchema() })
    store.body.value = 'Mine'
    await tick(20)
    const other = new BroadcastChannel(key)
    other.postMessage({ v: 1, t: Date.now() - 1000, d: { title: 'Theirs' } })
    await tick(40)
    expect(saved()).toEqual({ title: 'Theirs', body: 'Mine', items: [] })
    other.close()
  })

  test('an effect that fails on the saved copy is reported, and the store is ready', async () => {
    await reported(async (errors) => {
      const { driver } = recorded(0, copyOf({ title: 'Saved' }))
      const store = doc({ persist: { storage: driver }, schema: slowSchema() })
      const { stop } = watched(() => {
        if (store.title.value === 'Saved') throw new Error('Not my title')
      })
      await store.$ready
      expect([errors, store.$hydrated.value]).toEqual([['Error: Not my title'], true])
      stop()
    })
  })

  test('without consent any more, the copy goes when the check is over', async () => {
    const consent = signal(true)
    const { driver, saved } = recorded(0, copyOf({ title: 'Saved' }))
    doc({ persist: { storage: driver, enabled: () => consent.value }, schema: slowSchema() })
    consent.value = false
    await tick(40)
    expect(saved()).toBeUndefined()
  })

  test('a page shown again: what is typed while the copy is checked stays', async () => {
    const { driver, saved } = recorded(0, copyOf({ title: 'Ada' }))
    const store = doc({ persist: { storage: driver, sync: false }, schema: slowSchema() })
    await store.$ready
    window.dispatchEvent(new Event('pagehide'))
    driver.set('', copyOf({ title: 'Ada', body: 'Paris', items: [] }, Date.now() + 1))
    shown(true)
    store.title.value = 'Ada Lovelace'
    await tick(40)
    const both = { title: 'Ada Lovelace', body: 'Paris', items: [] }
    expect([store.$snapshot(), saved()]).toEqual([both, both])
    store.$dispose()
  })
})

describe('the baseline', () => {
  test('a change right after the start counts as one, with a saved copy on its way or none', async () => {
    const persisted: (Persist | undefined)[] = [
      undefined,
      { storage: recorded().driver },
      { storage: recorded(5).driver },
      { storage: recorded(5, copyOf({ body: 'Saved' })).driver },
    ]
    for (const persist of persisted) {
      const store = doc(persist ? { persist } : {})
      store.title.value = 'Typed'
      await store.$ready
      expect(store.$dirty.value).toBe(true)
      expect(store.$changes()).toEqual({ title: { from: '', to: 'Typed' } })
      store.$revert()
      expect(store.title.value).toBe('')
    }
  })

  test("no unsaved change is seen while the copy arrives, nor what the app's effects make of it", async () => {
    for (const ms of [0, 5]) {
      const { driver } = recorded(ms, copyOf({ items: [{ id: 1 }, { id: 2 }] }))
      const list = defineStore(
        uid('counted'),
        () => {
          const items = signal<Item[]>([])
          const count = signal(0)
          effect(() => {
            count.value = items.value.length
          })
          return { items, count }
        },
        { persist: { storage: driver, pick: ['items'] } },
      )
      const store = useStore(list)
      await store.$ready
      expect([store.count.value, store.$changes()]).toEqual([2, {}])

      const plain = doc({ persist: { storage: recorded(ms, copyOf({ title: 'Saved' })).driver } })
      const dirty = watched(() => plain.$dirty.value)
      await plain.$ready
      expect([plain.title.value, dirty.seen]).toEqual(['Saved', [false]])
      dirty.stop()
    }
  })

  test('$commit(saved) keeps what was typed while it was saved as a change', () => {
    const store = doc({})
    store.body.value = 'First half.'
    const sent = store.$snapshot()
    store.body.value = 'First half. Second half.'
    store.$commit(sent)
    expect(store.$dirty.value).toBe(true)
    expect(store.$changes()).toEqual({
      body: { from: 'First half.', to: 'First half. Second half.' },
    })
    store.$revert()
    expect(store.body.value).toBe('First half.')
    expect(store.$dirty.value).toBe(false)
    // Some of the fields: the others stay what they were.
    store.title.value = 'T'
    store.body.value = 'B'
    store.$commit({ title: 'T' })
    expect(store.$changes()).toEqual({ body: { from: 'First half.', to: 'B' } })
    // Without a state, or with something that is none, what the store holds now.
    store.$commit()
    expect(store.$dirty.value).toBe(false)
    store.title.value = 'U'
    Reflect.apply(store.$commit, undefined, [new Event('click')])
    expect(store.$dirty.value).toBe(false)
  })
})

describe('writing to a slow storage', () => {
  test('one write runs and one waits, with the newest state', async () => {
    const { driver, writes } = recorded(40)
    const store = doc({ persist: { storage: driver, sync: false } })
    await store.$ready
    const text = 'Please leave the parcel'
    for (const c of text) {
      store.body.value += c
      await tick(1)
    }
    await tick(120)
    expect(writes.map((w) => w.body)).toEqual(['P', text])
  })

  test('leaving or hiding the page starts what waits at once', async () => {
    const hide = (): void => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true })
      document.dispatchEvent(new Event('visibilitychange'))
      Reflect.deleteProperty(document, 'hidden')
    }
    const pagehide = () => window.dispatchEvent(new Event('pagehide'))
    const leave = [
      hide,
      pagehide,
      // A tab that is closed is hidden first: nothing goes out twice.
      () => {
        hide()
        pagehide()
      },
    ]
    for (const go of leave) {
      // The first write takes longer than the second: it arrives last, with the older state.
      const times = [60, 10, 10]
      const started: unknown[] = []
      let copy: unknown
      const storage: StorageDriver = {
        get: () => undefined,
        set: async (_key, value) => {
          started.push(fieldsOf(value).body)
          await Bun.sleep(times[started.length - 1] ?? 0)
          copy = value
        },
        remove: () => {},
      }
      const store = doc({ persist: { storage, sync: false } })
      await store.$ready
      store.body.value = 'a'
      await tick()
      store.body.value = 'ab'
      await tick()
      store.body.value = 'abc'
      expect(started).toEqual(['a'])
      go()
      expect(started).toEqual(['a', 'abc'])
      // A page that lives on writes once more after both.
      await tick(150)
      expect(started).toEqual(['a', 'abc', 'abc'])
      expect(fieldsOf(copy).body).toBe('abc')
      store.$dispose()
    }
  })

  test("a slow write that ends after another tab's holds that tab's change too", async () => {
    const key = uid('overtaken')
    let copy: unknown
    const taking = (ms: number): StorageDriver => ({
      get: () => copy,
      set: async (_key, value) => {
        await Bun.sleep(ms)
        copy = value
      },
      remove: () => {},
    })
    const [a, b] = [40, 1].map((ms) => doc({ persist: { key, storage: taking(ms) } }))
    if (!a || !b) return
    a.title.value = 'A'
    await tick(10)
    b.body.value = 'B'
    await tick(120)
    expect(fieldsOf(copy)).toEqual({ title: 'A', body: 'B', items: [] })
  })

  test("a driver's own kind of promise is waited for", async () => {
    let copy = copyOf({ title: 'Saved', body: 'Saved' })
    const later = <T>(value: T): Promise<T> => {
      const answer = Bun.sleep(5).then(() => value)
      // As a library's promise: it has `then`, and is no `Promise` of the page.
      return Object.create(null, {
        // biome-ignore lint/suspicious/noThenProperty: that is what it is.
        then: { value: answer.then.bind(answer) },
      })
    }
    const store = doc({
      persist: {
        storage: {
          get: () => later(copy),
          set: (_key, value) => {
            copy = value
            return later(undefined)
          },
          remove: () => {},
        },
      },
    })
    store.title.value = 'Typed'
    await store.$ready
    await tick(20)
    expect(fieldsOf(copy)).toEqual({ title: 'Typed', body: 'Saved', items: [] })
  })

  test('a store disposed before its copy was read still saves its change, with the rest of the copy', async () => {
    for (const schema of [undefined, slowSchema()])
      await reported(async (errors) => {
        const { driver, writes } = recorded(5, copyOf({ title: 'Saved', body: 'Saved' }))
        const store = doc({ persist: { storage: driver }, ...(schema && { schema }) })
        store.title.value = 'Typed'
        store.$dispose()
        await tick(50)
        expect(writes).toEqual([{ title: 'Typed', body: 'Saved', items: [] }])
        expect(errors).toEqual([])
      })
  })
})

describe('a page the browser kept and shows again', () => {
  const slow = (driver: StorageDriver, ms: number): StorageDriver => ({
    get: (key) => Bun.sleep(ms).then(() => driver.get(key)),
    set: (key, value) => Bun.sleep(ms).then(() => driver.set(key, value)),
    remove: (key) => Bun.sleep(ms).then(() => driver.remove(key)),
  })

  test('it takes what later pages saved, and its next change keeps that', async () => {
    const memory = memoryStorage()
    const kinds: [StorageDriver, Persist][] = [
      [webStorage('session'), { storage: 'session' }],
      [webStorage('local'), { storage: 'local', sync: false }],
      [memory, { storage: slow(memory, 5) }],
    ]
    for (const [read, persist] of kinds) {
      const key = uid('wizard')
      const store = doc({ persist: { ...persist, key } })
      await store.$ready
      store.title.value = 'Ada'
      window.dispatchEvent(new Event('pagehide'))
      await tick(20)
      // The next page of the wizard, in the same tab.
      read.set(key, copyOf({ title: 'Ada', body: 'Paris', items: [] }, Date.now() + 1))
      shown(true)
      await tick(20)
      expect(store.body.value).toBe('Paris')
      store.title.value = 'Ada Lovelace'
      await tick(30)
      expect(fieldsOf(read.get(key))).toEqual({ title: 'Ada Lovelace', body: 'Paris', items: [] })
      store.$dispose()
    }
  })

  test('a write still on its way ends first, and the copy of before does not come back', async () => {
    const { driver, writes } = recorded(30)
    const store = doc({ persist: { storage: driver, sync: false } })
    await store.$ready
    store.title.value = 'Ada'
    await tick(40)
    store.title.value = 'Ada Lovelace'
    window.dispatchEvent(new Event('pagehide'))
    shown(true)
    store.body.value = 'Typed after Back'
    await tick(150)
    expect(store.$snapshot()).toEqual({
      title: 'Ada Lovelace',
      body: 'Typed after Back',
      items: [],
    })
    expect(writes.at(-1)).toEqual({ title: 'Ada Lovelace', body: 'Typed after Back', items: [] })
    store.$dispose()
  })

  test('what a later page saved stays, also if writes were on their way as this one was left', async () => {
    let copy: unknown
    const storage: StorageDriver = {
      get: () => copy,
      // It is in the storage at once, and the page hears of it later: when it is shown again.
      set: (_key, value) => {
        copy = value
        return Bun.sleep(30)
      },
      remove: () => {},
    }
    const store = doc({ persist: { storage, sync: false } })
    await store.$ready
    store.title.value = 'Ada'
    await tick()
    store.title.value = 'Ada Lovelace'
    await tick()
    window.dispatchEvent(new Event('pagehide'))
    expect(fieldsOf(copy).title).toBe('Ada Lovelace')
    copy = copyOf({ title: 'Ada Lovelace', body: 'Paris', items: [] }, Date.now() + 1)
    document.dispatchEvent(new Event('visibilitychange'))
    shown(true)
    await tick(120)
    const all = { title: 'Ada Lovelace', body: 'Paris', items: [] }
    expect([store.$snapshot(), fieldsOf(copy)]).toEqual([all, all])
    store.$dispose()
  })

  test('a page that is shown for the first time reads its copy once', async () => {
    const { driver } = recorded(0, copyOf({ title: 'Saved' }))
    let reads = 0
    const store = doc({
      persist: {
        storage: {
          ...driver,
          get: (key) => {
            reads++
            return driver.get(key)
          },
        },
      },
    })
    shown(false)
    await tick()
    expect([store.title.value, reads]).toEqual(['Saved', 1])
  })
})
