/**
 * What a store saves and what it takes from its saved copy, the server, other tabs and a page the browser kept: none
 * of that is an edit of the visitor, and no edit of the visitor is lost to it.
 */
import '../dom/setup.ts'

import { describe, expect, test } from 'bun:test'
import { isRecord } from '#config/guards'
import { deserialize, stringify } from '#config/serial'
import type { StandardSchemaV1 } from '#config/standard-schema'
import { signal } from '#core'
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
const doc = (options: StoreOptions<Doc>) =>
  useStore(
    defineStore(
      uid('tab'),
      () => ({ title: signal(''), body: signal(''), items: signal<Item[]>([]) }),
      options,
    ),
  )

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
  return { driver, writes }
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

  test('a field changed while an async schema checks the saved copy stays', async () => {
    const schema: StandardSchemaV1<unknown, Record<string, unknown>> = {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: (value) => Bun.sleep(10).then(() => ({ value: Object(value) })),
      },
    }
    const { driver } = recorded(0, copyOf({ title: 'Saved', body: 'Saved' }))
    const store = doc({ persist: { storage: driver }, schema })
    store.title.value = 'Typed'
    await store.$ready
    expect(store.$snapshot()).toEqual({ title: 'Typed', body: 'Saved', items: [] })
    // `$ready` waits for the check: what the copy brought is where the store started.
    expect(store.$changes()).toEqual({ title: { from: '', to: 'Typed' } })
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

  test('leaving the page starts what waits at once', async () => {
    const { driver, writes } = recorded(60)
    const store = doc({ persist: { storage: driver, sync: false } })
    await store.$ready
    store.body.value = 'a'
    await tick()
    store.body.value = 'ab'
    await tick()
    store.body.value = 'abc'
    expect(writes.map((w) => w.body)).toEqual(['a'])
    window.dispatchEvent(new Event('pagehide'))
    expect(writes.map((w) => w.body)).toEqual(['a', 'abc'])
    await tick(150)
    expect(writes.length).toBe(2)
    store.$dispose()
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
