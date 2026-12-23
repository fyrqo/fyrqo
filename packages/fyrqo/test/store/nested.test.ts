import '../dom/setup.ts'
import { describe, expect, test } from 'bun:test'
import { deserialize as parse } from '#config/serial'
import { computed, effect, signal } from '#core'
import {
  defineStore,
  draft,
  linked,
  merge,
  move,
  reactive,
  reconcile,
  remove,
  set,
  setIn,
  toRaw,
  upsert,
  useStore,
} from '../../src/store/index.ts'

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
let n = 0
const uid = (name: string) => `${name}-${n++}`

/** Counts the runs of an effect that reads `read`. */
function runs(read: () => unknown): { count: number } {
  const seen = { count: 0 }
  effect(() => {
    read()
    seen.count++
  })
  return seen
}

/** Collects console.warn messages while `fn` runs. */
function warnings(fn: () => void): string[] {
  const out: string[] = []
  const original = console.warn
  // Development warnings: the build inlines `import.meta.env.DEV`; under `bun test` it is `process.env.DEV`.
  const dev = process.env.DEV
  process.env.DEV = 'true'
  console.warn = (...args: unknown[]) => void out.push(args.map(String).join(' '))
  try {
    fn()
  } finally {
    console.warn = original
    if (dev === undefined) delete process.env.DEV
    else process.env.DEV = dev
  }
  return out
}

interface User {
  name: string
  address: { city: string; zip?: string }
  tags: string[]
}
const ada = (): User => ({ name: 'Ada', address: { city: 'London' }, tags: ['a'] })

describe('draft', () => {
  test('changes give a new value that shares what was not touched; the old value is never changed', () => {
    const before = Object.freeze({
      ...ada(),
      address: Object.freeze({ city: 'London' }),
      tags: ['a'],
    })
    const user = signal<User>(before)
    user.update(
      draft((d) => {
        d.address.city = 'Paris'
      }),
    )
    expect(user.value.address.city).toBe('Paris')
    expect(before.address.city).toBe('London')
    expect(user.value.tags).toBe(before.tags)
    // Nothing changed: the very same value, so nothing updates.
    const now = user.value
    user.update(
      draft((d) => {
        d.name = 'Ada'
      }),
    )
    expect(user.value).toBe(now)
  })

  test('array methods, a returned value, and returning while changing (an error)', () => {
    const list = signal([{ id: 1 }, { id: 2 }, { id: 3 }])
    const first = list.value[0]
    list.update(
      draft((d) => {
        d.splice(1, 1)
        d.push({ id: 4 })
      }),
    )
    expect(list.value).toEqual([{ id: 1 }, { id: 3 }, { id: 4 }])
    expect(list.value[0]).toBe(first)
    list.update(draft(() => [{ id: 9 }]))
    expect(list.value).toEqual([{ id: 9 }])
    expect(() =>
      list.update(
        draft((d) => {
          d.push({ id: 10 })
          return [{ id: 11 }]
        }),
      ),
    ).toThrow('change the draft or return a new value, not both')
  })

  test('Date, Map and Set inside drafts are copied, not changed', () => {
    const value = { when: new Date(0), byId: new Map([['a', { n: 1 }]]), seen: new Set([1]) }
    const s = signal(value)
    s.update(
      draft((d) => {
        d.when.setTime(5)
        const a = d.byId.get('a')
        if (a) a.n = 2
        d.seen.add(2)
      }),
    )
    expect([s.value.when.getTime(), value.when.getTime()]).toEqual([5, 0])
    expect([s.value.byId.get('a')?.n, value.byId.get('a')?.n]).toEqual([2, 1])
    expect([s.value.seen.has(2), value.seen.has(2)]).toEqual([true, false])
    // Read but unchanged: the originals are kept.
    const same = s.value
    s.update(
      draft((d) => {
        void d.when.getTime()
        void d.byId.get('a')
        void d.seen.has(1)
      }),
    )
    expect(s.value).toBe(same)
  })

  test('a draft used after its update has ended is an error', () => {
    let kept: { a: number } | undefined
    signal({ a: 1 }).update(
      draft((d) => {
        kept = d
      }),
    )
    expect(() => kept?.a).toThrow()
  })
})

describe('update helpers', () => {
  test('setIn copies only the path, makes what is missing, and is typed', () => {
    const user = signal<User>(ada())
    const tags = user.value.tags
    setIn(user, ['address', 'city'], 'Paris')
    expect(user.value.address.city).toBe('Paris')
    expect(user.value.tags).toBe(tags)
    setIn(user, ['tags', 1], 'b')
    expect(user.value.tags).toEqual(['a', 'b'])
    const deep = signal<{ a?: { b?: { c: number } } }>({})
    setIn(deep, ['a', 'b', 'c'], 1)
    expect(deep.value).toEqual({ a: { b: { c: 1 } } })
    // @ts-expect-error: no such key
    setIn(user, ['address', 'town'], 'x')
    // @ts-expect-error: a city is a string
    setIn(user, ['address', 'city'], 1)
  })

  test('merge: deep, undefined leaves, null sets, missing objects made, only what differs copied', () => {
    const user = signal<User & { note: string | null }>({ ...ada(), note: 'x' })
    const tags = user.value.tags
    merge(user, { address: { zip: 'W1' }, name: undefined, note: null })
    expect(user.value).toEqual({
      name: 'Ada',
      address: { city: 'London', zip: 'W1' },
      tags: ['a'],
      note: null,
    })
    expect(user.value.tags).toBe(tags)
    const before = user.value
    merge(user, { address: { city: 'London' } })
    expect(user.value).toBe(before)
    const settings = signal<{ panel?: { open: boolean } }>({})
    merge(settings, { panel: { open: true } })
    expect(settings.value).toEqual({ panel: { open: true } })
  })

  test('merge arrays: replace, concat, byKey; a shape mismatch warns and the partial wins', () => {
    const s = signal({
      list: [
        { id: 1, v: 'a' },
        { id: 2, v: 'b' },
      ],
    })
    merge(s, { list: [{ id: 3, v: 'c' }] }, { arrays: 'concat' })
    expect(s.value.list.map((i) => i.id)).toEqual([1, 2, 3])
    merge(
      s,
      {
        list: [
          { id: 2, v: 'B' },
          { id: 4, v: 'd' },
        ],
      },
      { arrays: 'byKey' },
    )
    expect(s.value.list).toEqual([
      { id: 1, v: 'a' },
      { id: 2, v: 'B' },
      { id: 3, v: 'c' },
      { id: 4, v: 'd' },
    ])
    merge(s, { list: [{ id: 5, v: 'e' }] })
    expect(s.value.list).toEqual([{ id: 5, v: 'e' }])
    const odd = signal<{ x: unknown }>({ x: { a: 1 } })
    expect(warnings(() => merge(odd, { x: [1] }))).toEqual([
      '[fyrqo] merge: an array over a value that is not one; the array wins',
    ])
    expect(odd.value.x).toEqual([1])
    expect(warnings(() => merge(odd, { x: { b: 2 } }))).toEqual([
      '[fyrqo] merge: an object over an array; the object wins',
    ])
    expect(odd.value.x).toEqual({ b: 2 })
  })

  test('upsert updates every item with the key, or adds; remove by test or key; move clamps', () => {
    const todos = signal([
      { id: 1, done: false },
      { id: 2, done: false },
      { id: 2, done: false },
    ])
    upsert(todos, { id: 2, done: true })
    expect(todos.value.map((t) => t.done)).toEqual([false, true, true])
    upsert(todos, { id: 3, done: false })
    expect(todos.value.length).toBe(4)
    remove(todos, 2)
    expect(todos.value.map((t) => t.id)).toEqual([1, 3])
    remove(todos, (t) => t.id === 1)
    expect(todos.value.map((t) => t.id)).toEqual([3])
    const before = todos.value
    remove(todos, 99)
    expect(todos.value).toBe(before)
    const order = signal(['a', 'b', 'c', 'd'])
    move(order, 0, 2)
    expect(order.value).toEqual(['b', 'c', 'a', 'd'])
    move(order, 3, 99)
    expect(order.value).toEqual(['b', 'c', 'a', 'd'])
    move(order, 99, 0)
    expect(order.value).toEqual(['d', 'b', 'c', 'a'])
  })

  test('each helper is one update', () => {
    const user = signal<User>(ada())
    const seen = runs(() => user.value)
    merge(user, { name: 'Grace', address: { city: 'NYC', zip: '1' } })
    expect(seen.count).toBe(2)
  })
})

describe('reactive', () => {
  test('only what read a changed property updates', () => {
    const user = reactive(ada())
    const city = runs(() => user.address.city)
    const name = runs(() => user.name)
    user.address.city = 'Paris'
    expect([city.count, name.count]).toEqual([2, 1])
    user.address.city = 'Paris'
    expect(city.count).toBe(2)
  })

  test('arrays track items and length; methods are one write and search raw items', () => {
    const todos = reactive([{ id: 1, done: false }])
    const length = runs(() => todos.length)
    const first = runs(() => todos[0]?.done)
    todos.push({ id: 2, done: false })
    expect([length.count, first.count]).toEqual([2, 1])
    const second = todos[1]
    if (second) second.done = true
    expect(first.count).toBe(1)
    expect(todos.includes(todos[0] ?? { id: 0, done: false })).toBe(true)
    todos.splice(0, 1)
    expect(first.count).toBe(2)
    expect(toRaw(todos)).toEqual([{ id: 2, done: true }])
    const keys = runs(() => Object.keys(reactive({ a: 1 })))
    expect(keys.count).toBe(1)
  })

  test('Map and Set track by key and size', () => {
    const state = reactive({ byId: new Map<string, { n: number }>(), seen: new Set<number>() })
    const a = runs(() => state.byId.get('a')?.n)
    const size = runs(() => state.seen.size)
    state.byId.set('b', { n: 1 })
    expect(a.count).toBe(1)
    state.byId.set('a', { n: 1 })
    expect(a.count).toBe(2)
    const entry = state.byId.get('a')
    if (entry) entry.n = 2
    expect(a.count).toBe(3)
    state.seen.add(1)
    state.seen.add(1)
    expect(size.count).toBe(2)
    expect([...state.byId.keys()]).toEqual(['b', 'a'])
  })

  test('set with reconcile updates only what changed, and moves keyed items', () => {
    const list = reactive({
      items: [
        { id: 1, v: 'a' },
        { id: 2, v: 'b' },
      ],
    })
    const one = runs(() => list.items[0]?.v)
    const two = runs(() => list.items[1]?.v)
    set(
      list,
      reconcile(toRaw(list), {
        items: [
          { id: 1, v: 'a' },
          { id: 2, v: 'B' },
        ],
      }),
    )
    expect([one.count, two.count]).toEqual([1, 2])
    const raw1 = toRaw(list).items[0]
    set(
      list,
      reconcile(toRaw(list), {
        items: [
          { id: 2, v: 'B' },
          { id: 1, v: 'a' },
        ],
      }),
    )
    expect(toRaw(list).items[1]).toBe(raw1)
  })

  test('a store field can be reactive: saved and restored whole', async () => {
    const id = uid('reactive-store')
    const def = defineStore(id, () => ({ prefs: reactive({ theme: 'light', recent: ['a'] }) }), {
      persist: true,
    })
    const store = useStore(def)
    store.prefs.recent.push('b')
    await tick()
    expect(parse(JSON.parse(localStorage.getItem(`fyrqo:${id}`) ?? '{}').d)).toEqual({
      prefs: { theme: 'light', recent: ['a', 'b'] },
    })
    store.$patch({ prefs: { theme: 'dark', recent: [] } })
    expect([store.prefs.theme, store.prefs.recent.length]).toEqual(['dark', 0])
    expect(store.$snapshot()).toEqual({ prefs: { theme: 'dark', recent: [] } })
  })
})

describe('reconcile', () => {
  test('duplicate keys fall back to position, with a development warning', () => {
    const old = [
      { id: 1, v: 'a' },
      { id: 1, v: 'b' },
    ]
    let out: unknown
    expect(
      warnings(
        () =>
          (out = reconcile(old, [
            { id: 1, v: 'b' },
            { id: 1, v: 'a' },
          ])),
      ),
    ).toEqual(['[fyrqo] reconcile: two items have the same id; matched by position'])
    expect(out).toEqual([
      { id: 1, v: 'b' },
      { id: 1, v: 'a' },
    ])
  })
})

describe('linked', () => {
  test('a written value sticks until the source changes, then compute runs again with the previous one', () => {
    const items = signal(['a', 'b', 'c'])
    // `compute` sees the previous value, so the value's type is given: it can't be inferred from itself.
    const selected = linked<string[], string>(
      () => items.value,
      (list, prev) => (prev && list.includes(prev.value) ? prev.value : (list[0] ?? '')),
    )
    expect(selected.value).toBe('a')
    selected.value = 'c'
    expect(selected.value).toBe('c')
    items.value = ['b', 'c']
    expect(selected.value).toBe('c')
    items.value = ['x']
    expect(selected.value).toBe('x')
    selected.update((v) => `${v}!`)
    expect(selected.value).toBe('x!')
    const view = computed(() => selected.value.toUpperCase())
    expect(view.value).toBe('X!')
  })

  test('the previous value is the last one written, also when nothing read it since', () => {
    const items = signal(['a', 'b'])
    const selected = linked<string[], string>(
      () => items.value,
      (list, prev) => (prev && list.includes(prev.value) ? prev.value : (list[0] ?? '')),
    )
    expect(selected.value).toBe('a')
    selected.value = 'b'
    items.value = ['c', 'b']
    expect(selected.value).toBe('b')
  })
})

test('data fields with prototype names are own properties, never inherited write targets', () => {
  const inherited = { old: true }
  const target = reactive(Object.create({ nested: inherited }))
  const input = JSON.parse('{"nested":{"new":true},"__proto__":{"field":true}}')
  const prototype = Object.getPrototypeOf(target)
  set(target, input)
  expect(inherited).toEqual({ old: true })
  expect(Object.getPrototypeOf(target)).toBe(prototype)
  expect(Object.hasOwn(target, '__proto__')).toBe(true)
  expect(Object.hasOwn(reconcile({}, input), '__proto__')).toBe(true)
})
