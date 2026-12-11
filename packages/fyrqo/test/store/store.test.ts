import 'fake-indexeddb/auto'
import '../dom/setup.ts'

import { describe, expect, test } from 'bun:test'
import { computed, runInScope, signal } from '#core'
import type { StoreOptions } from '../../src/store/index.ts'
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

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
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
    a.$patch({ count: 5, label: 'y', nope: 1 })
    expect(b.count.value).toBe(5)
    a.$reset()
    expect(b.$snapshot()).toEqual({ count: 0, label: 'x' })
    expect(a.$hydrated.value).toBe(true)
  })

  test('server renders get an isolated instance per request scope', () => {
    const def = counter(uid('server'))
    const r1 = { data: new Map() }
    const r2 = { data: new Map() }
    const a = runInScope(r1, () => useStore(def))
    const a2 = runInScope(r1, () => useStore(def))
    const b = runInScope(r2, () => useStore(def))
    expect(a).toBe(a2)
    expect(a).not.toBe(b)
    a.count.value = 3
    expect(b.count.value).toBe(0)
    expect(useStore(def)).not.toBe(a)
    const state = r1.data.get(Symbol.for('fyrqo.state')) as Map<string, () => unknown>
    expect(state.get(def.id)?.()).toEqual({ count: 3, label: 'x' })
  })

  test('client stores start from the serialized server state', () => {
    const id = uid('handoff')
    const el = document.createElement('script')
    el.id = 'fyrqo-state'
    el.type = 'application/json'
    el.textContent = JSON.stringify({ [id]: { count: 7 } })
    document.body.append(el)
    delete (globalThis as Record<symbol, { serverState?: unknown }>)[Symbol.for('fyrqo.stores')]
    expect(useStore(counter(id)).count.value).toBe(7)
    el.remove()
  })
})

describe('persistence', () => {
  test('a migrate that throws keeps the defaults instead of breaking the page', async () => {
    const id = uid('badmigrate')
    localStorage.setItem(`fyrqo:${id}`, JSON.stringify({ v: 1, d: { count: 'weird' } }))
    const errors: unknown[] = []
    const original = globalThis.setTimeout
    globalThis.setTimeout = ((fn: () => void) => {
      try {
        fn()
      } catch (e) {
        errors.push(e)
      }
      return 0
    }) as typeof setTimeout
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
    globalThis.setTimeout = original
    expect(store.count.value).toBe(0)
    expect(errors.map(String)).toEqual(['Error: unexpected shape'])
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
    expect(JSON.parse(localStorage.getItem(key) ?? '').d.count).toBe(8)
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

  test('localStorage: loads, writes, versions and picks', async () => {
    const id = uid('local')
    localStorage.setItem(`fyrqo:${id}`, JSON.stringify({ v: 1, d: { count: 4, label: 'saved' } }))
    const store = useStore(counter(id, { persist: { pick: ['count'] } }))
    expect(store.count.value).toBe(4)
    expect(store.label.value).toBe('x')
    store.inc()
    await tick()
    expect(JSON.parse(localStorage.getItem(`fyrqo:${id}`) ?? '')).toEqual({ v: 1, d: { count: 5 } })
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
    expect(sessionStorage.getItem(`fyrqo:${sid}`)).toBe('{"v":1,"d":{"count":1,"label":"x"}}')

    const iid = uid('idb')
    await indexedDBStorage().set(`fyrqo:${iid}`, { v: 1, d: { count: 42 } })
    const store = useStore(counter(iid, { persist: { storage: 'indexeddb' } }))
    expect(store.$hydrated.value).toBe(false)
    await store.$ready
    expect(store.$hydrated.value).toBe(true)
    expect(store.count.value).toBe(42)
    store.inc()
    await tick(20)
    expect(await indexedDBStorage().get(`fyrqo:${iid}`)).toEqual({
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
    expect(writes).toEqual([{ v: 1, d: { count: 3, label: 'x' } }])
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
    const received: unknown[] = []
    otherTab.onmessage = (e) => received.push(e.data)
    store.inc()
    await tick(20)
    expect(received).toEqual([{ count: 1, label: 'x' }])
    otherTab.postMessage({ count: 10, label: 'remote' })
    await tick(20)
    expect(store.count.value).toBe(10)
    expect(store.label.value).toBe('remote')
    await tick(20)
    expect(received.length).toBe(1)
    otherTab.close()
  })
})

describe('helpers', () => {
  test('persisted single value', async () => {
    const key = uid('theme')
    const theme = persisted(key, 'system')
    expect(persisted(key, 'system')).toBe(theme)
    theme.value = 'dark'
    await tick()
    expect(JSON.parse(localStorage.getItem(key) ?? '')).toEqual({ v: 1, d: { value: 'dark' } })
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
    expect(JSON.parse(sessionStorage.getItem(`resource:${key}`) ?? '')).toEqual({
      v: 1,
      d: { value: 'fresh' },
    })
  })
})
