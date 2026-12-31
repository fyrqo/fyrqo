import 'fake-indexeddb/auto'
import { STATE_KEY, STORES_KEY } from '#config/keys'
import '../dom/setup.ts'

import { describe, expect, test } from 'bun:test'
import { isRecord } from '#config/guards'
import { deserialize, stringify } from '#config/serial'
import { computed, createRoot, effect, runInScope, signal } from '#core'
import type { PersistOptions, StorageDriver, StoreOptions } from '../../src/store/index.ts'
import {
  defineStore,
  indexedDBStorage,
  memoryStorage,
  persisted,
  resource,
  searchParam,
  useStore,
  webStorage,
} from '../../src/store/index.ts'

/** A saved copy as the app wrote it: the envelope, its data read back from the serialized form. */
const open = (env: unknown): { v: unknown; d: Record<string, unknown> } | null => {
  if (!env || typeof env !== 'object') return null
  const raw: unknown = Reflect.get(env, 'd')
  const d = Reflect.get(env, 'f') === 1 ? deserialize(raw) : raw
  return { v: Reflect.get(env, 'v'), d: isRecord(d) ? d : {} }
}

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
/**
 * `ms` later, when what the tabs have told each other by then has arrived, too: messages arrive in their order, so all
 * are there when this one is. A process that a busy machine stops for a while has its timers first.
 */
const heard = async (ms: number): Promise<void> => {
  await tick(ms)
  const [from, to] = [new BroadcastChannel('heard'), new BroadcastChannel('heard')]
  await new Promise((r) => {
    to.onmessage = r
    from.postMessage(null)
  })
  from.close()
  to.close()
}
let n = 0
const uid = (name: string) => `${name}-${n++}`

const counter = (id: string, persist?: StoreOptions<{ count: unknown; label: unknown }>) =>
  defineStore(
    id,
    () => {
      const count = signal(0)
      const label = signal('x')
      const double = computed(() => count.value * 2)
      return { count, label, double, inc: () => count.value++ }
    },
    persist,
  )

describe('global stores', () => {
  test('one instance per page, shared everywhere', () => {
    const def = counter(uid('shared'))
    const a = useStore(def)
    const b = useStore(def)
    expect(a).toBe(b)
    a.inc()
    expect(b.count.value).toBe(1)
    expect(b.double.value).toBe(2)
    expect(a.$snapshot()).toEqual({ count: 1, label: 'x' })
    // @ts-expect-error a field that the store does not have
    a.$patch({ count: 5, label: 'y', nope: 1 })
    expect(b.count.value).toBe(5)
    a.$reset()
    expect(b.$snapshot()).toEqual({ count: 0, label: 'x' })
    expect(a.$hydrated.value).toBe(true)
  })

  test('server renders get an isolated instance per request scope', () => {
    const def = counter(uid('server'))
    // Render scopes: each collects the state its stores hand to the browser.
    const r1 = { data: new Map<unknown, unknown>([[STATE_KEY, new Map()]]) }
    const r2 = { data: new Map<unknown, unknown>() }
    const a = runInScope(r1, () => useStore(def))
    const a2 = runInScope(r1, () => useStore(def))
    const b = runInScope(r2, () => useStore(def))
    expect(a).toBe(a2)
    expect(a).not.toBe(b)
    a.count.value = 3
    expect(b.count.value).toBe(0)
    expect(useStore(def)).not.toBe(a)
    const state = r1.data.get(STATE_KEY) as Map<string, () => unknown>
    expect(state.get(def.id)?.()).toEqual({ count: 3, label: 'x' })
    // A request scope that isn't a render hands nothing over.
    expect(r2.data.has(STATE_KEY)).toBe(false)
  })

  test('client stores start from the serialized server state', () => {
    const id = uid('handoff')
    const el = document.createElement('script')
    el.id = 'fyrqo-state'
    el.type = 'application/json'
    el.textContent = JSON.stringify({ [id]: { count: 7 } })
    document.body.append(el)
    delete (globalThis as Record<symbol, { serverState?: unknown }>)[STORES_KEY]
    expect(useStore(counter(id)).count.value).toBe(7)
    el.remove()
  })

  test('the serialized form keeps dates, maps and undefined across the handoff', () => {
    const id = uid('typed-handoff')
    const el = document.createElement('script')
    el.id = 'fyrqo-state'
    el.type = 'application/json'
    el.textContent = stringify({
      [id]: { when: new Date(0), seen: new Map([['a', 1]]), note: undefined },
    })
    document.body.append(el)
    delete (globalThis as Record<symbol, { serverState?: unknown }>)[STORES_KEY]
    const store = useStore(
      defineStore(id, () => ({
        when: signal(new Date(5)),
        seen: signal(new Map<string, number>()),
        note: signal<string | undefined>('default'),
      })),
    )
    expect(store.when.value).toEqual(new Date(0))
    expect(store.seen.value.get('a')).toBe(1)
    expect(store.note.value).toBeUndefined()
    el.remove()
  })

  describe('the next page of client navigation', () => {
    /** What the page says of the stores, and with `opens` what the next one says. `everybody`: it is no one's page. */
    const pages = (first: object, everybody = false) => {
      const el = document.createElement('script')
      el.id = 'fyrqo-state'
      el.type = 'application/json'
      const say = (state: object, everybody: boolean): void => {
        el.textContent = JSON.stringify(state)
        el.toggleAttribute('data-everybody', everybody)
      }
      say(first, everybody)
      document.body.append(el)
      Reflect.deleteProperty(globalThis, STORES_KEY)
      return {
        opens: (state: object, everybody = false) => {
          say(state, everybody)
          Reflect.set(Reflect.get(globalThis, STORES_KEY), 'serverState', undefined)
          document.dispatchEvent(new CustomEvent('fyrqo:state'))
        },
        end: () => el.remove(),
      }
    }

    test('a store in use takes what the server changed, but not where the visitor changed it', () => {
      const id = uid('next')
      const { opens, end } = pages({ [id]: { count: 1, label: 'a' } })
      const store = useStore(counter(id))
      const seen: unknown[] = []
      createRoot(() => effect(() => seen.push([store.count.value, store.$dirty.value])))
      opens({ [id]: { count: 2, label: 'a' } })
      // At once, and nothing of it is a change made here.
      expect(seen).toEqual([
        [1, false],
        [2, false],
      ])
      store.label.value = 'mine'
      opens({ [id]: { count: 3, label: 'b' } })
      expect([store.count.value, store.label.value]).toEqual([3, 'mine'])
      expect(store.$changes()).toEqual({ label: { from: 'a', to: 'mine' } })
      // Pages that say nothing new, or do not have the store.
      opens({ [id]: { count: 3, label: 'b' } })
      opens({})
      expect([store.count.value, store.label.value]).toEqual([3, 'mine'])
      // Given up, the field is the server's again.
      store.$revert()
      opens({ [id]: { count: 3, label: 'b' } })
      expect([store.label.value, store.$dirty.value]).toEqual(['b', false])
      end()
    })

    test('a page made for every visitor says nothing of a field that nobody filled', async () => {
      const id = uid('everybody')
      const { opens, end } = pages({ [id]: { count: 4, label: 'ann' } })
      const store = useStore(counter(id))
      const seen = (): unknown[] => [store.count.value, store.label.value]
      opens({ [id]: { count: 0, label: 'news' } }, true)
      expect(seen()).toEqual([4, 'news'])
      opens({ [id]: { count: 0, label: 'x' } }, true)
      expect(seen()).toEqual([4, 'news'])
      // A page of this visitor: the bag is empty now.
      opens({ [id]: { count: 0, label: 'ann' } })
      expect(seen()).toEqual([0, 'ann'])
      end()
      // The browser loads one: the copy from the last visit is all that is known, also when the state is the server's.
      const saved = uid('everybody-saved')
      const first = pages({ [saved]: { count: 0, label: 'x' } }, true)
      localStorage.setItem(`fyrqo:${saved}`, JSON.stringify({ v: 1, d: { count: 7 } }))
      expect(useStore(counter(saved, { persist: { source: 'server' } })).count.value).toBe(7)
      first.end()
    })

    test('a saved store takes it as `persist.source` says: from the device, from the server, or from both', async () => {
      const larger: PersistOptions<object>['source'] = (server, saved) => ({
        count: Math.max(Number(server?.count), Number(saved?.count)),
      })
      for (const [source, start, next, last] of [
        // What the device saved stays. A field where it had nothing else is the server's.
        ['storage', [5, 'light'], [5, 'light'], [5, 'light', 9]],
        ['server', [1, 'dark'], [2, 'blue'], [7, 'blue', 9]],
        // What it leaves out is the server's.
        [larger, [5, 'dark'], [5, 'blue'], [7, 'blue', 9]],
      ] as const) {
        const id = uid('next-saved')
        const copy = (): unknown => open(JSON.parse(localStorage.getItem(`fyrqo:${id}`) ?? ''))?.d
        localStorage.setItem(
          `fyrqo:${id}`,
          JSON.stringify({ v: 1, d: { count: 5, label: 'light' } }),
        )
        const { opens, end } = pages({ [id]: { count: 1, label: 'dark', stock: 4 } })
        const store = useStore(
          defineStore(id, () => ({ count: signal(0), label: signal(''), stock: signal(0) }), {
            persist: { debounce: 0, source },
          }),
        )
        await store.$ready
        const seen = (): unknown[] => [store.count.value, store.label.value]
        expect(seen()).toEqual([...start])
        opens({ [id]: { count: 2, label: 'blue', stock: 4 } })
        expect([seen(), store.$dirty.value]).toEqual([[...next], false])
        opens({ [id]: { count: 7, label: 'blue', stock: 9 } })
        expect([...seen(), store.stock.value]).toEqual([...last])
        await tick(10)
        expect(copy()).toEqual({ count: last[0], label: last[1], stock: last[2] })
        store.$dispose()
        end()
      }
    })
  })
})

describe('persistence: the serialized form', () => {
  test('a URL, which a browser does not copy to another tab, arrives there with the rest of its write', async () => {
    const key = uid('url-tabs')
    const tab = () =>
      useStore(
        defineStore(
          uid('url'),
          () => ({ link: signal(new URL('https://a.example/')), n: signal(0) }),
          {
            persist: { key, debounce: 0 },
          },
        ),
      )
    const [here, there] = [tab(), tab()]
    here.link.value = new URL('https://b.example/path?q=1')
    here.n.value = 2
    await heard(30)
    expect([there.link.value.href, there.n.value]).toEqual(['https://b.example/path?q=1', 2])
    // What that tab writes now does not put the old address back.
    there.n.value = 3
    await heard(30)
    const { d } = open(JSON.parse(localStorage.getItem(key) ?? 'null')) ?? {}
    expect([String(d?.link), d?.n]).toEqual(['https://b.example/path?q=1', 3])
    here.$dispose()
    there.$dispose()
  })

  test('a date and a set come back as a date and a set after a reload', async () => {
    const id = uid('typed-save')
    const make = () =>
      defineStore(id, () => ({ due: signal(new Date(0)), tags: signal(new Set(['a'])) }), {
        persist: true,
      })
    const store = useStore(make())
    store.due.value = new Date(86_400_000)
    store.tags.value = new Set(['a', 'b'])
    await tick(20)
    delete (globalThis as Record<symbol, unknown>)[STORES_KEY]
    const again = useStore(make())
    expect(again.due.value).toEqual(new Date(86_400_000))
    expect([...again.tags.value]).toEqual(['a', 'b'])
  })

  test("a field that can't be saved is reported with the store and the field, not dropped", async () => {
    const id = uid('unsaveable')
    const errors: unknown[] = []
    const original = globalThis.reportError
    globalThis.reportError = (e) => void errors.push(e)
    const store = useStore(
      defineStore(id, () => ({ handler: signal<unknown>(null) }), { persist: true }),
    )
    store.handler.value = () => {}
    await tick(20)
    globalThis.reportError = original
    expect(errors.map(String)).toEqual([
      `SerialError: a function can't be serialized in store ${id} at .handler`,
    ])
  })
})

describe('persistence', () => {
  test('a migrate that throws keeps the defaults instead of breaking the page', async () => {
    const id = uid('badmigrate')
    localStorage.setItem(`fyrqo:${id}`, JSON.stringify({ v: 1, d: { count: 'weird' } }))
    const errors: unknown[] = []
    const original = globalThis.reportError
    globalThis.reportError = (e) => void errors.push(e)
    const store = useStore(
      counter(id, {
        persist: {
          version: 2,
          migrate: () => {
            throw new Error('unexpected shape')
          },
        },
      }),
    )
    globalThis.reportError = original
    expect(store.count.value).toBe(0)
    expect(errors.map(String)).toEqual(['Error: unexpected shape'])
    // It would report again for each `pageshow` of the tests that run after this one.
    store.$dispose()
    // Saved data that can't be read at all (or a prototype trick) is ignored too.
    for (const [suffix, raw] of [
      ['garbled', '{not json'],
      ['proto', '{"v":1,"d":{"__proto__":{"polluted":1},"count":3}}'],
    ]) {
      const key = uid(suffix as string)
      localStorage.setItem(`fyrqo:${key}`, raw as string)
      const s = useStore(counter(key, { persist: true }))
      expect(s.count.value).toBe(suffix === 'proto' ? 3 : 0)
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  test('consent: nothing is read or written until enabled; revoking clears the saved copy', async () => {
    const id = uid('consent')
    const key = `fyrqo:${id}`
    localStorage.setItem(key, JSON.stringify({ v: 1, d: { count: 7 } }))
    const consent = signal(false)
    const store = useStore(counter(id, { persist: { enabled: () => consent.value } }))
    // Not read without consent.
    expect(store.count.value).toBe(0)
    // Granting consent restores the saved copy instead of overwriting it...
    consent.value = true
    await tick()
    expect(store.count.value).toBe(7)
    // ...and then saves changes.
    store.inc()
    await tick()
    expect(open(JSON.parse(localStorage.getItem(key) ?? 'null'))?.d.count).toBe(8)
    // Revoking removes what was saved.
    consent.value = false
    await tick()
    expect(localStorage.getItem(key)).toBeNull()
    store.inc()
    await tick()
    expect(localStorage.getItem(key)).toBeNull()

    // A plain boolean works too.
    const off = uid('off')
    useStore(counter(off, { persist: { enabled: false } })).inc()
    await tick()
    expect(localStorage.getItem(`fyrqo:${off}`)).toBeNull()
  })

  test('consent off from the start: an edit keeps the saved copy, and granting merges the two', async () => {
    const kept = new Map<string, unknown>([
      ['prefs', { v: 1, d: { units: 'imperial', lang: 'fr' } }],
    ])
    const log: string[] = []
    const allowed = signal(false)
    const store = useStore(
      defineStore(uid('prefs'), () => ({ units: signal('metric'), lang: signal('en') }), {
        persist: {
          key: 'prefs',
          enabled: () => allowed.value,
          sync: false,
          storage: {
            get: (k) => {
              log.push('get')
              return kept.get(k)
            },
            set: (k, v) => {
              log.push('set')
              kept.set(k, v)
            },
            remove: (k) => {
              log.push('remove')
              kept.delete(k)
            },
          },
        },
      }),
    )
    expect(store.$snapshot()).toEqual({ units: 'metric', lang: 'en' })
    // Only the units change, in memory: the saved copy, French included, stays as it was.
    store.units.value = 'km'
    await tick()
    expect(log).toEqual([])
    expect(open(kept.get('prefs'))).toEqual({ v: 1, d: { units: 'imperial', lang: 'fr' } })
    // Granted: the saved copy is read, the edit wins over its units, and the result is saved.
    allowed.value = true
    await tick()
    expect(store.$snapshot()).toEqual({ units: 'km', lang: 'fr' })
    expect(log).toEqual(['get', 'set'])
    expect(open(kept.get('prefs'))).toEqual({ v: 1, d: { units: 'km', lang: 'fr' } })
    // Switching it off removes the copy, once; edits made while off don't touch storage again.
    allowed.value = false
    await tick()
    store.lang.value = 'de'
    await tick()
    expect(log).toEqual(['get', 'set', 'remove'])
    allowed.value = true
    await tick()
    expect(open(kept.get('prefs'))).toEqual({ v: 1, d: { units: 'km', lang: 'de' } })
  })

  test('localStorage: loads, writes, versions and picks', async () => {
    const id = uid('local')
    localStorage.setItem(`fyrqo:${id}`, JSON.stringify({ v: 1, d: { count: 4, label: 'saved' } }))
    const store = useStore(counter(id, { persist: { pick: ['count'] } }))
    expect(store.count.value).toBe(4)
    expect(store.label.value).toBe('x')
    store.inc()
    await tick()
    expect(open(JSON.parse(localStorage.getItem(`fyrqo:${id}`) ?? 'null'))).toEqual({
      v: 1,
      d: { count: 5 },
    })
  })

  test('migrates older versions and ignores unknown data', () => {
    const id = uid('migrate')
    localStorage.setItem(`fyrqo:${id}`, JSON.stringify({ v: 1, d: { total: 9 } }))
    const store = useStore(
      counter(id, {
        persist: { version: 2, migrate: (d, from) => (from === 1 ? { count: d.total } : {}) },
      }),
    )
    expect(store.count.value).toBe(9)
    const other = uid('garbage')
    localStorage.setItem(`fyrqo:${other}`, '"nonsense"')
    expect(useStore(counter(other, { persist: true })).count.value).toBe(0)
  })

  test('sessionStorage and IndexedDB', async () => {
    const sid = uid('session')
    const s = useStore(counter(sid, { persist: { storage: 'session' } }))
    s.inc()
    await tick()
    // The envelope flags the serialized form (`f: 1`) its data is in, and when it was written (`w`, for `maxAge`).
    const env = JSON.parse(sessionStorage.getItem(`fyrqo:${sid}`) ?? '{}')
    expect(Object.keys(env)).toEqual(['v', 'f', 'w', 'd'])
    expect([env.v, env.f, JSON.stringify(env.d)]).toEqual([1, 1, '[{"count":1,"label":2},1,"x"]'])
    expect(Math.abs(Date.now() - env.w)).toBeLessThan(1000)

    const iid = uid('idb')
    await indexedDBStorage().set(`fyrqo:${iid}`, { v: 1, d: { count: 42 } })
    const store = useStore(counter(iid, { persist: { storage: 'indexeddb' } }))
    expect(store.$hydrated.value).toBe(false)
    await store.$ready
    expect(store.$hydrated.value).toBe(true)
    expect(store.count.value).toBe(42)
    store.inc()
    await tick(20)
    expect(open(await indexedDBStorage().get(`fyrqo:${iid}`))).toEqual({
      v: 1,
      d: { count: 43, label: 'x' },
    })
    await indexedDBStorage().remove(`fyrqo:${iid}`)
    expect(await indexedDBStorage().get(`fyrqo:${iid}`)).toBeUndefined()
  })

  test('consent withdrawn during an async read: the read is dropped and the copy removed', async () => {
    const id = uid('late')
    const consent = signal(true)
    let resolve: (v: unknown) => void = () => {}
    const removed: string[] = []
    const store = useStore(
      counter(id, {
        persist: {
          enabled: () => consent.value,
          storage: {
            get: () => new Promise((r) => (resolve = r)),
            set: () => {},
            remove: (k) => void removed.push(k),
          },
          sync: false,
        },
      }),
    )
    consent.value = false
    resolve({ v: 1, d: { count: 9 } })
    await store.$ready
    await tick()
    expect(store.count.value).toBe(0)
    expect(removed).toEqual([`fyrqo:${id}`])
  })

  test('a removal waits for a slower write before it', async () => {
    const id = uid('order')
    const consent = signal(true)
    const log: string[] = []
    const store = useStore(
      counter(id, {
        persist: {
          enabled: () => consent.value,
          storage: {
            get: () => null,
            set: () => Bun.sleep(20).then(() => void log.push('set')),
            remove: () => void log.push('remove'),
          },
          sync: false,
        },
      }),
    )
    store.inc()
    await tick()
    consent.value = false
    await Bun.sleep(40)
    expect(log).toEqual(['set', 'remove'])
  })

  test('accepts a custom driver', async () => {
    const writes: unknown[] = []
    const id = uid('custom')
    const store = useStore(
      counter(id, {
        persist: {
          storage: {
            get: () => ({ v: 1, d: { count: 2 } }),
            set: (_k, v) => void writes.push(v),
            remove: () => {},
          },
          sync: false,
        },
      }),
    )
    expect(store.count.value).toBe(2)
    store.inc()
    await tick()
    expect(writes.map(open)).toEqual([{ v: 1, d: { count: 3, label: 'x' } }])
  })

  test('drivers handle custom, memory and failing storage', () => {
    const mem = memoryStorage()
    mem.set('a', 1)
    expect(mem.get('a')).toBe(1)
    mem.remove('a')
    expect(mem.get('a')).toBeUndefined()
    const local = webStorage('local')
    local.set('k', { a: 1 })
    expect(local.get('k')).toEqual({ a: 1 })
    local.remove('k')
    expect(local.get('k')).toBeUndefined()
    localStorage.setItem('bad', '{')
    expect(local.get('bad')).toBeUndefined()
  })

  test('syncs across tabs through BroadcastChannel without echoing', async () => {
    const id = uid('sync')
    const store = useStore(counter(id, { persist: { storage: 'memory' } }))
    const otherTab = new BroadcastChannel(`fyrqo:${id}`)
    const received: { v: number; t: number; d: unknown }[] = []
    otherTab.onmessage = (e) => received.push(e.data)
    store.inc()
    await tick(20)
    // The fields that changed, and when: not the ones this tab left alone.
    expect(received.map((m) => [m.v, m.d])).toEqual([[1, { count: 1 }]])
    const t = received[0]?.t ?? 0
    expect(t).toBeGreaterThan(Date.now() - 1000)
    otherTab.postMessage({ v: 1, t: t + 1, d: { count: 10, label: 'remote', double: 1, nope: 1 } })
    await tick(20)
    expect(store.count.value).toBe(10)
    expect(store.label.value).toBe('remote')
    // A change older than the one this tab has is not applied, and nothing else on the channel is.
    otherTab.postMessage({ v: 1, t: t - 1, d: { count: 3 } })
    otherTab.postMessage({ count: 4, label: 'old format' })
    // A tab of an earlier Fyrqo sends no version: its shape is unknown.
    otherTab.postMessage({ t: t + 2, d: { count: 5 } })
    await tick(20)
    expect(store.$snapshot()).toEqual({ count: 10, label: 'remote' })
    expect(received.length).toBe(1)
    otherTab.close()
  })
})

// Two tabs are two stores under one storage key: each has its own state, and they share the storage
// and the channel, as two documents of one origin do.
const prefs = (key: string, debounce: number) =>
  defineStore(uid('tab'), () => ({ units: signal('metric'), language: signal('en') }), {
    persist: { key, debounce },
  })
const saved = (key: string): unknown => open(JSON.parse(localStorage.getItem(key) ?? 'null'))?.d

describe('persistence: edits that cross', () => {
  test('an edit made while an async read is on its way is kept, merged and saved', async () => {
    const id = uid('draft')
    let resolve: (v: unknown) => void = () => {}
    const writes: unknown[] = []
    const store = useStore(
      defineStore(id, () => ({ title: signal(''), region: signal('none') }), {
        persist: {
          storage: {
            get: () => new Promise((r) => (resolve = r)),
            set: (_k, v) => void writes.push(v),
            remove: () => {},
          },
          sync: false,
        },
      }),
    )
    store.title.value = 'Today'
    // Nothing is written before the saved copy has been read: the write would replace it.
    await tick()
    expect(writes.map(open)).toEqual([])
    resolve({ v: 1, d: { title: 'Yesterday', region: 'eu' } })
    await store.$ready
    expect(store.$snapshot()).toEqual({ title: 'Today', region: 'eu' })
    await tick()
    expect(writes.map(open)).toEqual([{ v: 1, d: { title: 'Today', region: 'eu' } }])
  })

  test('a field set back to its first value during the read still wins over the saved one', async () => {
    let resolve: (v: unknown) => void = () => {}
    const store = useStore(
      defineStore(uid('back'), () => ({ title: signal('') }), {
        persist: {
          storage: {
            get: () => new Promise((r) => (resolve = r)),
            set: () => {},
            remove: () => {},
          },
          sync: false,
        },
      }),
    )
    store.title.value = 'Today'
    store.title.value = ''
    resolve({ v: 1, d: { title: 'Yesterday' } })
    await store.$ready
    expect(store.title.value).toBe('')
  })

  test("another tab's change that arrives during the read is newer than the saved copy", async () => {
    const id = uid('remote')
    let resolve: (v: unknown) => void = () => {}
    const store = useStore(
      defineStore(id, () => ({ title: signal(''), region: signal('none') }), {
        persist: {
          storage: {
            get: () => new Promise((r) => (resolve = r)),
            set: () => {},
            remove: () => {},
          },
        },
      }),
    )
    const otherTab = new BroadcastChannel(`fyrqo:${id}`)
    otherTab.postMessage({ v: 1, t: Date.now(), d: { title: 'Elsewhere' } })
    await heard(20)
    resolve({ v: 1, d: { title: 'Yesterday', region: 'eu' } })
    await store.$ready
    expect(store.$snapshot()).toEqual({ title: 'Elsewhere', region: 'eu' })
    otherTab.close()
  })

  test('two tabs change different fields inside the write delay: both changes reach both and the storage', async () => {
    const key = uid('prefs')
    const a = useStore(prefs(key, 30))
    const b = useStore(prefs(key, 30))
    a.units.value = 'imperial'
    await tick(10)
    b.language.value = 'fr'
    await heard(120)
    expect(a.$snapshot()).toEqual({ units: 'imperial', language: 'fr' })
    expect(b.$snapshot()).toEqual({ units: 'imperial', language: 'fr' })
    expect(saved(key)).toEqual({ units: 'imperial', language: 'fr' })
    // A reload reads what both tabs show.
    expect(useStore(prefs(key, 30)).$snapshot()).toEqual({ units: 'imperial', language: 'fr' })
  })

  test('two tabs write different fields at the same moment: nothing is lost', async () => {
    const key = uid('prefs')
    const a = useStore(prefs(key, 0))
    const b = useStore(prefs(key, 0))
    // Both writes leave before either tab hears of the other's.
    a.units.value = 'imperial'
    b.language.value = 'fr'
    await heard(60)
    expect(a.$snapshot()).toEqual({ units: 'imperial', language: 'fr' })
    expect(b.$snapshot()).toEqual({ units: 'imperial', language: 'fr' })
    expect(saved(key)).toEqual({ units: 'imperial', language: 'fr' })
    expect(useStore(prefs(key, 0)).$snapshot()).toEqual({ units: 'imperial', language: 'fr' })
  })

  test('two tabs change the same field: one value wins in both, in storage and after a reload', async () => {
    for (const [debounce, gap] of [
      [0, 0],
      [30, 10],
    ] as const) {
      const key = uid('prefs')
      const a = useStore(prefs(key, debounce))
      const b = useStore(prefs(key, debounce))
      a.units.value = 'imperial'
      if (gap) await tick(gap)
      b.units.value = 'nautical'
      await heard(120)
      const winner = a.units.value
      expect(['imperial', 'nautical']).toContain(winner)
      expect(b.units.value).toBe(winner)
      expect(saved(key)).toEqual({ units: winner, language: 'en' })
      expect(useStore(prefs(key, debounce)).units.value).toBe(winner)
    }
  })

  test('a tab of another store version: its changes are not merged, in either direction', async () => {
    const key = uid('invoice')
    // The previous release keeps dollars; the next one cents, and migrates a saved copy from dollars.
    const older = useStore(
      defineStore(uid('tab'), () => ({ amount: signal(10), note: signal('') }), {
        persist: { key, version: 1 },
      }),
    )
    const newer = () =>
      defineStore(uid('tab'), () => ({ amount: signal(1000), note: signal('') }), {
        persist: {
          key,
          version: 2,
          migrate: (d, from) => (from === 1 ? { ...d, amount: Number(d.amount) * 100 } : d),
        },
      })
    const next = useStore(newer())
    expect(next.amount.value).toBe(1000)
    // The older tab saves 25 dollars: the newer one does not take 25 as cents.
    older.amount.value = 25
    await heard(20)
    expect(next.amount.value).toBe(1000)
    // The saved copy is the older tab's, and a newer tab that loads it migrates it.
    expect(useStore(newer()).amount.value).toBe(2500)
    // The other way: the newer tab's cents are not taken as dollars, and its note doesn't arrive alone either.
    next.amount.value = 4000
    next.note.value = 'paid'
    await heard(20)
    expect(older.$snapshot()).toEqual({ amount: 25, note: '' })
    // Edits from both tabs: each keeps its own, and same-version tabs still sync.
    const twin = useStore(newer())
    older.note.value = 'old tab'
    next.note.value = 'new tab'
    await heard(20)
    expect(older.note.value).toBe('old tab')
    expect(twin.note.value).toBe('new tab')
  })

  test("a message of another version moves neither a field nor the tab's clock", async () => {
    const id = uid('clock')
    const store = useStore(counter(id, { persist: { storage: 'memory' } }))
    const otherTab = new BroadcastChannel(`fyrqo:${id}`)
    const received: { t: number }[] = []
    otherTab.onmessage = (e) => received.push(e.data)
    const future = Date.now() + 1e9
    otherTab.postMessage({ v: 2, t: future, d: { count: 99 } })
    await heard(20)
    expect(store.count.value).toBe(0)
    store.inc()
    await heard(20)
    // Its own next change is stamped with its own time, not after the rejected one's.
    expect(received.length).toBe(1)
    expect(received[0]?.t ?? future).toBeLessThan(future)
    otherTab.close()
  })

  test('three tabs at once: every tab and the storage end with all three changes', async () => {
    const key = uid('trio')
    const def = () =>
      defineStore(uid('tab'), () => ({ a: signal(0), b: signal(0), c: signal(0) }), {
        persist: { key },
      })
    const tabs = [useStore(def()), useStore(def()), useStore(def())] as const
    tabs[0].a.value = 1
    tabs[1].b.value = 2
    tabs[2].c.value = 3
    await heard(60)
    for (const tab of tabs) expect(tab.$snapshot()).toEqual({ a: 1, b: 2, c: 3 })
    expect(saved(key)).toEqual({ a: 1, b: 2, c: 3 })
  })
})

describe('persistence: a driver that fails', () => {
  /** Runs `fn` with the page's error reporting caught: what the store reports, it reports there. */
  const reported = async (fn: (errors: unknown[]) => Promise<void>): Promise<void> => {
    const errors: unknown[] = []
    const original = globalThis.reportError
    globalThis.reportError = (e) => void errors.push(e)
    try {
      await fn(errors)
    } finally {
      globalThis.reportError = original
    }
  }
  const prefs = (driver: StorageDriver) =>
    defineStore(uid('prefs'), () => ({ units: signal('metric'), lang: signal('en') }), {
      persist: { storage: driver, sync: false },
    })
  const saved = { v: 1, d: { units: 'imperial', lang: 'fr' } }

  for (const how of ['throws', 'rejects'] as const)
    test(`a read that ${how}: the store starts, nothing is written over the copy, and the next change reads again`, async () => {
      await reported(async (errors) => {
        let up = false
        const writes: unknown[] = []
        const store = useStore(
          prefs({
            get: () => {
              if (up) return saved
              if (how === 'throws') throw new Error('offline')
              return Promise.reject(new Error('offline'))
            },
            set: (_k, v) => void writes.push(v),
            remove: () => {},
          }),
        )
        await store.$ready
        expect(store.$snapshot()).toEqual({ units: 'metric', lang: 'en' })
        expect(errors.map(String)).toEqual(['Error: offline'])
        // An edit while the copy could not be read: in memory, and the read is tried again before any write.
        store.units.value = 'km'
        await tick()
        expect(writes.map(open)).toEqual([])
        expect(errors.length).toBe(2)
        up = true
        store.units.value = 'miles'
        await tick()
        expect(store.$snapshot()).toEqual({ units: 'miles', lang: 'fr' })
        expect(writes.map(open)).toEqual([{ v: 1, d: { units: 'miles', lang: 'fr' } }])
      })
    })

  for (const how of ['throws', 'rejects'] as const)
    test(`a write that ${how} is reported, not left unhandled, and the next change writes again`, async () => {
      await reported(async (errors) => {
        let up = false
        const writes: unknown[] = []
        const store = useStore(
          prefs({
            get: () => undefined,
            set: (_k, v) => {
              if (up) return void writes.push(v)
              if (how === 'throws') throw new Error('quota')
              return Promise.reject(new Error('quota'))
            },
            remove: () => {},
          }),
        )
        store.units.value = 'km'
        await tick()
        expect(errors.map(String)).toEqual(['Error: quota'])
        expect(store.units.value).toBe('km')
        up = true
        store.lang.value = 'fr'
        await tick()
        // Every field: the one whose write failed too.
        expect(writes.map(open)).toEqual([{ v: 1, d: { units: 'km', lang: 'fr' } }])
      })
    })
})

describe('helpers', () => {
  test('persisted single value', async () => {
    const key = uid('theme')
    const theme = persisted(key, 'system')
    expect(persisted(key, 'system')).toBe(theme)
    theme.value = 'dark'
    await tick()
    expect(open(JSON.parse(localStorage.getItem(key) ?? 'null'))).toEqual({
      v: 1,
      d: { value: 'dark' },
    })
  })

  test('searchParam mirrors the URL', () => {
    // Test files share one page: start from a known URL whatever ran before.
    history.replaceState(null, '', '/page?x=1')
    const q = searchParam('q', '')
    const x = searchParam('x')
    expect(x.value).toBe('1')
    q.value = 'hello world'
    expect(new URL(location.href).searchParams.get('q')).toBe('hello world')
    q.value = ''
    expect(location.search).toBe('?x=1')
    history.replaceState(null, '', '/page?x=1&q=back')
    dispatchEvent(new PopStateEvent('popstate'))
    expect(q.value).toBe('back')
    expect(runInScope({ data: new Map() }, () => searchParam('x', 'srv')).value).toBe('srv')
  })

  test('searchParam keeps to the number of changes that browsers take, and ends at the last value', async () => {
    history.replaceState(null, '', '/page')
    const native = history.replaceState
    const [level, dispose] = createRoot((d) => [searchParam('level'), d] as const)
    let [changes, refused] = [0, 0]
    history.replaceState = (...args) => {
      changes++
      // What other code of the page changed counts as well: the browser may refuse any.
      if (changes === 10) {
        refused++
        throw new DOMException('The operation is insecure.', 'SecurityError')
      }
      native.apply(history, args)
    }
    try {
      for (let i = 1; i <= 9; i++) level.value = `${i}`
      expect(location.search).toBe('?level=9')
      // Refused, and no error for the code that set the value.
      level.value = '10'
      expect([refused, location.search]).toEqual([1, '?level=9'])
      for (let i = 11; i <= 500; i++) level.value = `${i}`
      await tick(1000)
      expect(location.search).toBe('?level=500')
      // A slider that is dragged, a value with every frame.
      for (let i = 1; i <= 100; i++) {
        level.value = `drag-${i}`
        await tick(5)
      }
      for (let i = 0; i < 40 && location.search !== '?level=drag-100'; i++) await tick(50)
      expect(location.search).toBe('?level=drag-100')
      expect(changes).toBeLessThan(75)
      // Gone with its page: nothing is written later.
      for (let i = 0; i < 100; i++) level.value = `last-${i}`
      dispose()
      history.pushState(null, '', '/other')
      await tick(300)
      expect(location.search).toBe('')
    } finally {
      history.replaceState = native
    }
  })

  test('searchParam follows a client navigation once it commits, and stops listening when disposed', () => {
    history.replaceState(null, '', '/invoices?filter=due')
    const [filter, dispose] = createRoot((d) => [searchParam('filter', 'all'), d] as const)
    expect(filter.value).toBe('due')
    // The client router pushes the next URL without a `popstate`, then says the navigation ended.
    history.pushState(null, '', '/invoices?filter=paid')
    document.dispatchEvent(new CustomEvent('fyrqo:navigate-end'))
    expect(filter.value).toBe('paid')
    // A navigation that never commits (refused, or overtaken) never ends: nothing to follow.
    document.dispatchEvent(new CustomEvent('fyrqo:navigate-cancel'))
    expect([filter.value, location.search]).toEqual(['paid', '?filter=paid'])
    history.pushState(null, '', '/invoices')
    document.dispatchEvent(new CustomEvent('fyrqo:navigate-end'))
    expect([filter.value, location.search]).toEqual(['all', ''])
    dispose()
    history.pushState(null, '', '/invoices?filter=due')
    document.dispatchEvent(new CustomEvent('fyrqo:navigate-end'))
    dispatchEvent(new PopStateEvent('popstate'))
    expect(filter.value).toBe('all')
  })

  test('resource tracks loading, data, errors and refetch', async () => {
    let calls = 0
    const r = resource(async () => {
      calls++
      if (calls === 2) throw new Error('boom')
      return calls
    })
    expect(r.loading.value).toBe(true)
    await tick()
    expect(r.data.value).toBe(1)
    expect(r.loading.value).toBe(false)
    await r.refetch()
    expect(r.error.value).toBeInstanceOf(Error)
    expect(r.data.value).toBe(1)
    await r.refetch()
    expect(r.data.value).toBe(3)
    expect(r.error.value).toBeUndefined()

    const key = uid('cached')
    const cached = resource(async () => 'fresh', { cacheKey: key })
    await tick()
    expect(cached.data.value).toBe('fresh')
    expect(open(JSON.parse(sessionStorage.getItem(`resource:${key}`) ?? 'null'))).toEqual({
      v: 1,
      d: { value: 'fresh' },
    })
  })

  /** A fetcher that answers `value` (or throws it, when it's an Error) after `ms`. */
  const answers =
    <T>(ms: number, value: T) =>
    async (): Promise<T> => {
      await Bun.sleep(ms)
      if (value instanceof Error) throw value
      return value
    }

  test("initial (the loader's) wins over the cacheKey copy from an earlier visit, and replaces it", async () => {
    const key = uid('cached-initial')
    sessionStorage.setItem(
      `resource:${key}`,
      JSON.stringify({ v: 1, f: 1, w: Date.now(), d: [{ value: 1 }, 'last visit'] }),
    )
    let fetched = 0
    const r = resource(
      async () => {
        fetched++
        return 'fetched'
      },
      { cacheKey: key, initial: 'from the loader', staleTime: 60_000 },
    )
    expect(r.data.value).toBe('from the loader')
    await tick()
    // Fresh for `staleTime`: not fetched again at once.
    expect(fetched).toBe(0)
    expect(open(JSON.parse(sessionStorage.getItem(`resource:${key}`) ?? 'null'))?.d).toEqual({
      value: 'from the loader',
    })
  })

  test('two resources under one cacheKey: an older answer arriving later does not roll the data back', async () => {
    const key = uid('orders-grid')
    const first = resource(answers(45, 'stale'), { cacheKey: key })
    const second = resource(answers(5, 'fresh'), { cacheKey: key })
    await tick(20)
    expect([first.data.value, second.data.value]).toEqual(['fresh', 'fresh'])
    await tick(50)
    // The first fetch began before the second: its answer is older, and is dropped.
    expect([first.data.value, second.data.value]).toEqual(['fresh', 'fresh'])
    expect([first.loading.value, second.loading.value]).toEqual([false, false])
    expect(open(JSON.parse(sessionStorage.getItem(`resource:${key}`) ?? 'null'))).toEqual({
      v: 1,
      d: { value: 'fresh' },
    })
    // A refetch from either is the newest from then on, and both readers see it run.
    const again = first.refetch()
    expect(second.loading.value).toBe(true)
    await again
    expect([second.data.value, second.loading.value]).toEqual(['stale', false])
  })

  test('one cacheKey: a failure, a remount and another key', async () => {
    const key = uid('grid')
    const a = resource(answers(30, 'old'), { cacheKey: key })
    const b = resource(answers(5, new Error('down')), { cacheKey: key })
    await tick(60)
    // The newest fetch failed: both readers see the error, and the older answer is not taken instead.
    expect(a.error.value).toBeInstanceOf(Error)
    expect([a.data.value, b.data.value]).toEqual([undefined, undefined])
    await b.refetch()
    expect(b.error.value).toBeInstanceOf(Error)

    // An island that goes away mid-fetch and mounts again: the new mount's fetch is the one that counts.
    const remount = uid('remount')
    const [, dispose] = createRoot(
      (d) => [resource(answers(40, 'first mount'), { cacheKey: remount }), d] as const,
    )
    dispose()
    const mounted = resource(answers(5, 'second mount'), { cacheKey: remount })
    await tick(70)
    expect(mounted.data.value).toBe('second mount')

    // Another key is another data set.
    const other = resource(answers(40, 'other'), { cacheKey: uid('other') })
    const mine = resource(answers(5, 'mine'), { cacheKey: uid('mine') })
    await tick(70)
    expect([other.data.value, mine.data.value]).toEqual(['other', 'mine'])
  })
})

describe('reconcile (RFC 0016)', () => {
  const list = (id: string, options: StoreOptions<{ items: unknown }> = {}) =>
    defineStore(id, () => ({ items: signal<{ id: number; n: string }[]>([]) }), options)

  const serverState = (id: string, state: unknown): (() => void) => {
    const el = document.createElement('script')
    el.id = 'fyrqo-state'
    el.type = 'application/json'
    el.textContent = JSON.stringify({ [id]: state })
    document.body.append(el)
    delete (globalThis as Record<symbol, unknown>)[STORES_KEY]
    return () => el.remove()
  }

  test('a saved copy equal to the server state changes nothing', async () => {
    const id = uid('rec-saved')
    const items = [
      { id: 1, n: 'a' },
      { id: 2, n: 'b' },
    ]
    localStorage.setItem(`fyrqo:${id}`, JSON.stringify({ v: 1, d: { items } }))
    const done = serverState(id, { items })
    const store = useStore(list(id, { persist: true }))
    const first = store.items.peek()
    let runs = 0
    createRoot(() => computed(() => runs++ + store.items.value.length).value)
    await store.$ready
    expect(store.items.peek()).toBe(first)
    expect(runs).toBe(1)
    done()
  })

  test('another tab changing one item replaces only that item', async () => {
    const id = uid('rec-tab')
    const store = useStore(list(id, { persist: true }))
    store.items.value = [
      { id: 1, n: 'a' },
      { id: 2, n: 'b' },
    ]
    await tick()
    const [a, b] = store.items.peek()
    const otherTab = new BroadcastChannel(`fyrqo:${id}`)
    otherTab.postMessage({
      v: 1,
      t: Date.now() + 1000,
      d: {
        items: [
          { id: 1, n: 'a' },
          { id: 2, n: 'B' },
        ],
      },
    })
    await tick(20)
    otherTab.close()
    expect(store.items.peek()[0]).toBe(a)
    expect(store.items.peek()[1]).not.toBe(b)
    expect(store.items.peek()[1]?.n).toBe('B')
  })

  test('reconcile: false writes outside data as it comes', () => {
    const id = uid('rec-off')
    const items = [{ id: 1, n: 'a' }]
    const done = serverState(id, { items })
    const store = useStore(list(id, { reconcile: false }))
    expect(store.items.peek()).toEqual(items)
    done()
  })

  test('a resource answering the same data again keeps its reference', async () => {
    const r = resource(async () => [{ id: 1, n: 'a' }])
    await tick()
    const first = r.data.peek()
    await r.refetch()
    expect(r.data.peek()).toBe(first)
    const off = resource(async () => [{ id: 1, n: 'a' }], { reconcile: false })
    await tick()
    const before = off.data.peek()
    await off.refetch()
    expect(off.data.peek()).not.toBe(before)
    expect(off.data.peek()).toEqual(before)
  })
})

test('persisted and resource initial values belong to each request', () => {
  const key = uid('private')
  const read = (initial: string) =>
    runInScope({ data: new Map() }, () => [
      persisted(key, initial).value,
      resource(async () => '', { cacheKey: key + '-r', initial }).data.value,
    ])
  expect(read('one')).toEqual(['one', 'one'])
  expect(read('two')).toEqual(['two', 'two'])
})

test('pagehide commits pending drafts and session storage stays local by default', async () => {
  const key = uid('draft')
  const persist = { storage: 'session' as const, key, debounce: 5000 }
  const one = useStore(counter(uid('tab'), { persist }))
  const two = useStore(counter(uid('tab'), { persist }))
  one.inc()
  window.dispatchEvent(new Event('pagehide'))
  expect(sessionStorage.getItem(key)).not.toBeNull()
  await tick()
  expect(two.count.value).toBe(0)
  one.$dispose()
  two.$dispose()
})
test('a failed IndexedDB write rejects without disabling later writes or removal', async () => {
  const driver = indexedDBStorage(uid('failed'))
  await expect(Promise.resolve(driver.set('bad', () => {}))).rejects.toThrow()
  await driver.set('ok', 1)
  expect(await driver.get('ok')).toBe(1)
  await driver.remove('ok')
  expect(await driver.get('ok')).toBeUndefined()
})
