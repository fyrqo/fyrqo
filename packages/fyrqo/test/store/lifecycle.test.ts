import '../dom/setup.ts'

import { describe, expect, spyOn, test } from 'bun:test'
import { stringify } from '#config/serial'
import type { StandardSchemaV1 } from '#config/standard-schema'
import { computed, createRoot, effect, signal } from '#core'
import { s } from '../../src/openapi/index.ts'
import type { StorageDriver, StoreOptions } from '../../src/store/index.ts'
import {
  defineStore,
  draft,
  history,
  memoryStorage,
  reactive,
  select,
  useStore,
} from '../../src/store/index.ts'

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
let n = 0
const uid = (name: string) => `${name}-${n++}`

interface Address {
  street: string
  city: string
}

/** A settings form: a plain field, a nested object, a list. */
type Settings = { email: unknown; address: unknown; tags: unknown }

const settings = (id: string, options: StoreOptions<Settings> = {}) =>
  defineStore(
    id,
    () => ({
      email: signal('a@example.com'),
      address: signal<Address>({ street: 'Main', city: 'Oslo' }),
      tags: signal<string[]>([]),
    }),
    options,
  )

/** Runs `fn` with development warnings on (`import.meta.env.DEV` is `process.env.DEV` under `bun test`). */
async function inDev<T>(fn: () => T | Promise<T>): Promise<{ result: T; errors: string[] }> {
  const errors: string[] = []
  const original = console.error
  const dev = process.env.DEV
  process.env.DEV = 'true'
  console.error = (...args: unknown[]) => void errors.push(args.map(String).join(' '))
  try {
    return { result: await fn(), errors }
  } finally {
    console.error = original
    if (dev === undefined) delete process.env.DEV
    else process.env.DEV = dev
  }
}

/** A server snapshot on the page, as the handler writes it. */
function withSnapshot(state: Record<string, unknown>, fn: () => void): void {
  const el = document.createElement('script')
  el.id = 'fyrqo-state'
  el.type = 'application/json'
  el.textContent = stringify(state)
  document.body.append(el)
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('fyrqo.stores')]
  try {
    fn()
  } finally {
    el.remove()
    delete (globalThis as Record<symbol, unknown>)[Symbol.for('fyrqo.stores')]
  }
}

test('development names what $patch can set nothing for', async () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const setup = () => {
      const items = signal(['a'])
      const count = computed(() => items.value.length)
      return { items, count, clear: () => (items.value = []) }
    }
    const id = uid('patch')
    await inDev(() => {
      const store = useStore(defineStore(id, setup))
      store.$patch({ items: ['a', 'b'] })
      expect(warn).not.toHaveBeenCalled()
      // What an answer holds is not always typed.
      const answer: object = { items: [], itmes: ['c'], count: 5 }
      store.$patch(answer)
      expect(store.$snapshot()).toEqual({ items: [] })
    })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]?.[0])).toContain(
      `store '${id}': $patch set nothing for itmes, count.`,
    )
  } finally {
    warn.mockRestore()
  }
})

describe('defaults and the baseline', () => {
  test('$reset goes back to the defaults, $revert to the baseline; both take fields', () => {
    const id = uid('baseline')
    withSnapshot({ [id]: { email: 'server@example.com' } }, () => {
      const store = useStore(settings(id))
      expect(store.$dirty.value).toBe(false)
      store.email.value = 'edited@example.com'
      store.tags.value = ['x']
      expect(store.$dirty.value).toBe(true)
      store.$revert(['email'])
      expect(store.email.value).toBe('server@example.com')
      expect(store.tags.value).toEqual(['x'])
      store.$revert()
      expect(store.tags.value).toEqual([])
      expect(store.$dirty.value).toBe(false)
      store.$reset(['email'])
      expect(store.email.value).toBe('a@example.com')
      expect(store.$dirty.value).toBe(true)
    })
  })

  test('$dirty compares all the way down; $changes names the paths; $isDirty one field', () => {
    const store = useStore(settings(uid('dirty')))
    store.address.value = { street: 'Main', city: 'Oslo' }
    expect(store.$dirty.value).toBe(false)
    store.address.value = draft<Address>((a) => {
      a.city = 'Bergen'
    })(store.address.value)
    store.email.value = 'b@example.com'
    expect(store.$dirty.value).toBe(true)
    expect(store.$changes()).toEqual({
      email: { from: 'a@example.com', to: 'b@example.com' },
      'address.city': { from: 'Oslo', to: 'Bergen' },
    })
    expect(store.$isDirty('address')).toBe(true)
    expect(store.$isDirty('tags')).toBe(false)
    store.$commit()
    expect([store.$dirty.value, store.$changes()]).toEqual([false, {}])
    // Back to the old value is a change from the new baseline.
    store.email.value = 'a@example.com'
    expect(store.$changes()).toEqual({ email: { from: 'b@example.com', to: 'a@example.com' } })
  })

  test('$revert before the saved copy arrives goes to the defaults; the copy then sets the baseline', async () => {
    const id = uid('async-baseline')
    let resolve: (v: unknown) => void = () => {}
    const driver: StorageDriver = {
      get: () => new Promise((r) => (resolve = r)),
      set: () => {},
      remove: () => {},
    }
    const store = useStore(settings(id, { persist: { storage: driver, sync: false } }))
    // An edit while the read is on its way is kept (the read doesn't undo it), and so is reverting it.
    store.tags.value = ['typed']
    store.$revert()
    expect(store.tags.value).toEqual([])
    resolve({ v: 1, f: 1, w: Date.now(), d: JSON.parse(stringify({ email: 'saved@example.com' })) })
    await store.$ready
    expect(store.email.value).toBe('saved@example.com')
    expect(store.$dirty.value).toBe(false)
  })

  test('$commit during the async read: the read does not move the baseline', async () => {
    const id = uid('commit-during-load')
    let resolve: (v: unknown) => void = () => {}
    const driver: StorageDriver = {
      get: () => new Promise((r) => (resolve = r)),
      set: () => {},
      remove: () => {},
    }
    const store = useStore(settings(id, { persist: { storage: driver, sync: false } }))
    store.email.value = 'committed@example.com'
    store.$commit()
    resolve({ v: 1, f: 1, w: Date.now(), d: JSON.parse(stringify({ tags: ['saved'] })) })
    await store.$ready
    expect(store.tags.value).toEqual(['saved'])
    expect(store.$changes()).toEqual({ tags: { from: [], to: ['saved'] } })
  })
})

describe('the unsaved-changes guard', () => {
  const navigate = (): boolean => {
    let cancelled = false
    document.dispatchEvent(
      new CustomEvent('fyrqo:navigate-start', {
        detail: { cancel: () => (cancelled = true) },
        cancelable: true,
      }),
    )
    return cancelled
  }

  test('asks only while dirty, with its message; a refusal cancels the navigation', () => {
    const asked: string[] = []
    const original = globalThis.confirm
    let answer = false
    globalThis.confirm = (message?: string) => {
      asked.push(String(message))
      return answer
    }
    try {
      const store = useStore(settings(uid('guard'), { guard: { message: () => 'Discard?' } }))
      expect(navigate()).toBe(false)
      expect(asked).toEqual([])
      store.email.value = 'x@example.com'
      expect(navigate()).toBe(true)
      answer = true
      expect(navigate()).toBe(false)
      expect(asked).toEqual(['Discard?', 'Discard?'])
      store.$commit()
      expect(navigate()).toBe(false)
      expect(asked).toHaveLength(2)
      store.$dispose()
    } finally {
      globalThis.confirm = original
    }
  })

  test('a reload or a closed tab is held back only while dirty', () => {
    const store = useStore(settings(uid('unload'), { guard: 'dirty' }))
    const unload = (): boolean => {
      const e = new Event('beforeunload', { cancelable: true })
      dispatchEvent(e)
      return e.defaultPrevented
    }
    expect(unload()).toBe(false)
    store.tags.value = ['changed']
    expect(unload()).toBe(true)
    store.$revert()
    expect(unload()).toBe(false)
    store.$dispose()
  })
})

describe('history', () => {
  const counter = (options?: Parameters<typeof history>[0]) =>
    useStore(
      defineStore(uid('history'), () => ({ count: signal(0), name: signal('') }), {
        history: history({ groupMs: 0, ...options }),
      }),
    )

  test('undo and redo, step by step; a new change drops what could be redone', () => {
    const store = counter()
    expect(store.$canUndo.value).toBe(false)
    store.count.value = 1
    store.count.value = 2
    expect(store.$canUndo.value).toBe(true)
    store.$undo()
    expect(store.count.value).toBe(1)
    expect(store.$canRedo.value).toBe(true)
    store.$undo()
    store.$undo()
    expect(store.count.value).toBe(0)
    store.$redo()
    expect(store.count.value).toBe(1)
    store.count.value = 5
    expect(store.$canRedo.value).toBe(false)
  })

  test('changes close together are one step; $batch makes one step of anything', () => {
    const store = counter({ groupMs: 10_000 })
    for (const c of 'word') store.name.value += c
    store.$undo()
    expect(store.name.value).toBe('')
    store.$batch(() => {
      store.count.value = 1
      store.name.value = 'both'
    })
    store.count.value = 2
    store.$undo()
    expect([store.count.value, store.name.value]).toEqual([1, 'both'])
    store.$undo()
    expect([store.count.value, store.name.value]).toEqual([0, ''])
  })

  test('the limit drops the oldest; fields limits what is undone', () => {
    const store = counter({ limit: 2, fields: ['count'] })
    for (let i = 1; i <= 4; i++) store.count.value = i
    store.name.value = 'not undone'
    store.$undo()
    store.$undo()
    store.$undo()
    expect([store.count.value, store.name.value]).toEqual([2, 'not undone'])
  })

  test('$reset and $revert are steps of their own, and $commit keeps history', () => {
    const store = counter()
    store.count.value = 3
    store.$commit()
    store.$reset()
    expect(store.count.value).toBe(0)
    store.$undo()
    expect(store.count.value).toBe(3)
    store.count.value = 4
    store.$revert()
    store.$undo()
    expect(store.count.value).toBe(4)
  })

  test('a reactive field is undone whole', () => {
    const store = useStore(
      defineStore(uid('history-reactive'), () => ({ doc: reactive({ title: 'a', tags: ['x'] }) }), {
        history: history({ groupMs: 0 }),
      }),
    )
    store.doc.title = 'b'
    store.doc.tags.push('y')
    store.$undo()
    expect([store.doc.title, [...store.doc.tags]]).toEqual(['b', ['x']])
    store.$undo()
    expect(store.doc.title).toBe('a')
    store.$redo()
    expect(store.doc.title).toBe('b')
  })

  test('an effect that undoes a step undoes one', () => {
    const store = counter()
    for (let i = 1; i <= 4; i++) store.count.value = i
    const back = signal(0)
    const stop = createRoot((dispose) => {
      effect(() => {
        if (back.value) store.$undo()
      })
      return dispose
    })
    back.value++
    expect(store.count.value).toBe(3)
    stop()
  })

  test('without history the controls do nothing', () => {
    const store = useStore(settings(uid('no-history')))
    store.email.value = 'x@example.com'
    store.$undo()
    expect([store.email.value, store.$canUndo.value]).toEqual(['x@example.com', false])
    expect(store.$batch(() => 7)).toBe(7)
  })
})

describe('$subscribe and select', () => {
  test('$subscribe hears each change with what changed, for the fields asked, until it stops', () => {
    const store = useStore(settings(uid('subscribe')))
    const heard: unknown[] = []
    const stop = store.$subscribe((state, changes) => heard.push([state.email, changes]), {
      fields: ['email'],
    })
    store.tags.value = ['ignored']
    store.email.value = 'one@example.com'
    stop()
    store.email.value = 'two@example.com'
    expect(heard).toEqual([
      ['one@example.com', { email: { from: 'a@example.com', to: 'one@example.com' } }],
    ])
  })

  test('select updates only when its result changes', () => {
    const store = useStore(settings(uid('select')))
    const count = select(store, (s) => s.tags.value.length)
    let runs = 0
    effect(() => {
      count.value
      runs++
    })
    store.tags.value = ['a']
    store.tags.value = ['b']
    store.email.value = 'x@example.com'
    expect([count.value, runs]).toEqual([1, 2])
  })
})

describe('keyed instances and $dispose', () => {
  test('each key is an instance of its own, saved under its own key', async () => {
    const storage = memoryStorage()
    const def = settings(uid('editor'), { persist: { storage, sync: false } })
    const one = useStore(def, { key: '1' })
    const two = useStore(def, { key: '2' })
    expect(useStore(def, { key: '1' })).toBe(one)
    expect(one).not.toBe(useStore(def))
    one.email.value = 'one@example.com'
    await tick()
    expect(two.email.value).toBe('a@example.com')
    expect(await storage.get(`fyrqo:${def.id}:1`)).toBeDefined()
    expect(await storage.get(`fyrqo:${def.id}:2`)).toBeUndefined()
    expect(one.$id).toBe(`${def.id}:1`)
  })

  test('$dispose stops saving and subscriptions, drops later writes, and frees the key', async () => {
    const writes: unknown[] = []
    const driver: StorageDriver = {
      get: () => undefined,
      set: (_k, v) => void writes.push(v),
      remove: () => {},
    }
    const def = settings(uid('dispose'), {
      persist: { storage: driver, sync: false, debounce: 50 },
    })
    const store = useStore(def, { key: 'a' })
    let heard = 0
    store.$subscribe(() => heard++)
    store.email.value = 'pending@example.com'
    store.$dispose()
    // What waited for its write is saved; nothing after.
    await tick()
    expect(writes).toHaveLength(1)
    store.$patch({ email: 'late@example.com' })
    store.email.value = 'direct@example.com'
    await tick(60)
    expect(writes).toHaveLength(1)
    expect(heard).toBe(1)
    expect(store.$patch === useStore(def, { key: 'a' }).$patch).toBe(false)
  })

  test('in development the page lists its stores for devtools, until disposed', async () => {
    const { result: store } = await inDev(() => useStore(settings(uid('devtools'))))
    const listed = (): unknown =>
      (globalThis as { __FYRQO_STORES__?: Map<string, unknown> }).__FYRQO_STORES__?.get(store.$id)
    expect(listed()).toBe(store)
    await inDev(() => store.$dispose())
    expect(listed()).toBeUndefined()
  })
})

describe('schema', () => {
  const schema = s.object({
    email: s.string().email(),
    address: s.object({ street: s.string(), city: s.string() }),
    tags: s.array(s.string()),
  })

  test('a server snapshot it rejects is dropped, and development says why', async () => {
    const id = uid('schema-server')
    const { errors } = await inDev(() =>
      withSnapshot({ [id]: { email: 'not an email' } }, () => {
        expect(useStore(settings(id, { schema })).email.value).toBe('a@example.com')
      }),
    )
    expect(errors).toEqual([
      `[fyrqo] store ${id}: the server snapshot rejected by its schema: email: Invalid email`,
    ])
  })

  test('a saved copy is checked as part of the whole, and what the schema parsed is taken', () => {
    const storage = memoryStorage()
    const id = uid('schema-saved')
    const trimmed: StandardSchemaV1 = {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: (v) => {
          const data = Object(v)
          return typeof data.email === 'string'
            ? { value: { ...data, email: data.email.trim() } }
            : { issues: [{ message: 'Required', path: ['email'] }] }
        },
      },
    }
    storage.set(`fyrqo:${id}`, {
      v: 1,
      f: 1,
      w: Date.now(),
      d: JSON.parse(stringify({ email: '  b@example.com ' })),
    })
    const store = useStore(
      settings(id, { schema: trimmed, persist: { storage, sync: false, pick: ['email'] } }),
    )
    expect(store.email.value).toBe('b@example.com')
  })

  test('an async schema applies the data when it answers', async () => {
    const id = uid('schema-async')
    const later: StandardSchemaV1 = {
      '~standard': { version: 1, vendor: 'test', validate: async (value) => ({ value }) },
    }
    let store = useStore(settings(id))
    withSnapshot({ [id]: { email: 'async@example.com' } }, () => {
      store = useStore(settings(id, { schema: later }))
      expect(store.email.value).toBe('a@example.com')
    })
    await tick()
    expect(store.email.value).toBe('async@example.com')
  })
})

describe('maxAge', () => {
  const load = (w: number | undefined, maxAge = 1000): string => {
    const storage = memoryStorage()
    const id = uid('max-age')
    const env = {
      v: 1,
      f: 1,
      ...(w === undefined ? {} : { w }),
      d: JSON.parse(stringify({ email: 'saved@example.com' })),
    }
    storage.set(`fyrqo:${id}`, env)
    return useStore(settings(id, { persist: { storage, sync: false, maxAge } })).email.value
  }

  test('a fresh copy is kept; an old one, one from the future and one without a write time are dropped', () => {
    expect(load(Date.now() - 500)).toBe('saved@example.com')
    expect(load(Date.now() - 5000)).toBe('a@example.com')
    expect(load(Date.now() + 60_000)).toBe('a@example.com')
    expect(load(undefined)).toBe('a@example.com')
  })
})
