import { describe, expect, test } from 'bun:test'
import { reactive } from '#store'
import { createRoot, For, onCleanup, Show, signal } from '../../src/core/index.ts'

/** A component's output, read as the DOM runtime reads it: functions are called until a value comes out. */
const read = (out: unknown): unknown => {
  while (typeof out === 'function') out = out()
  return out
}

describe('Show with a function of the value (finding 73)', () => {
  interface User {
    name: string
  }

  test('another truthy value renders the function again, and disposes what the previous one made', () => {
    const user = signal<User | null>({ name: 'Ada' })
    const calls: string[] = []
    const disposed: string[] = []
    const view = createRoot(() =>
      Show({
        get when() {
          return user.value
        },
        fallback: 'guest',
        children: (u: User) => {
          calls.push(u.name)
          onCleanup(() => disposed.push(u.name))
          return `hi ${u.name}`
        },
      }),
    )
    expect(read(view)).toBe('hi Ada')
    // Straight from one account to another: before, the label (and anything it captured) stayed Ada's.
    user.value = { name: 'Bea' }
    expect(read(view)).toBe('hi Bea')
    expect(calls).toEqual(['Ada', 'Bea'])
    expect(disposed).toEqual(['Ada'])
    user.value = null
    expect(read(view)).toBe('guest')
    expect(disposed).toEqual(['Ada', 'Bea'])
    user.value = { name: 'Cy' }
    expect(read(view)).toBe('hi Cy')
    expect(calls).toEqual(['Ada', 'Bea', 'Cy'])
  })

  test('two different truthy primitives, and the same value again', () => {
    const id = signal<number | string>(1)
    const calls: unknown[] = []
    const view = createRoot(() =>
      Show({
        get when() {
          return id.value
        },
        children: (v: number | string) => {
          calls.push(v)
          return `#${v}`
        },
      }),
    )
    expect(read(view)).toBe('#1')
    id.value = 2
    expect(read(view)).toBe('#2')
    id.value = 'x'
    expect(read(view)).toBe('#x')
    // A falsy value in between shows nothing; 0 is falsy like before.
    id.value = 0
    expect(read(view)).toBeUndefined()
    id.value = 'x'
    expect(read(view)).toBe('#x')
    expect(calls).toEqual([1, 2, 'x', 'x'])
  })

  test('plain children depend on the condition only', () => {
    const user = signal<User | null>({ name: 'Ada' })
    let reads = 0
    const view = createRoot(() =>
      Show({
        get when() {
          return user.value
        },
        get children() {
          reads++
          return 'signed in'
        },
      }),
    )
    expect(read(view)).toBe('signed in')
    user.value = { name: 'Bea' }
    expect(read(view)).toBe('signed in')
    expect(reads).toBe(1)
  })
})

describe('For with a key (finding 74, RFC 0016 part 3)', () => {
  interface Item {
    id: string
    label: string
  }
  const item = (id: string, label = id): Item => ({ id, label })

  /** A keyed For whose rows print `label@index`: each row is a function, so its identity can be checked. */
  function keyed(list: { value: Item[] }) {
    const created: string[] = []
    const disposed: string[] = []
    const view = createRoot(() =>
      For({
        get each() {
          return list.value
        },
        key: (x: Item) => x.id,
        fallback: 'empty',
        children: (x, i) => {
          const id = x().id
          created.push(id)
          onCleanup(() => disposed.push(id))
          return (): string => `${x().label}@${i()}`
        },
      }),
    )
    const out = (): (() => string)[] => {
      const v = (view as () => unknown)()
      return Array.isArray(v) ? v : []
    }
    const texts = (): string[] => out().map((row) => row())
    return { view, out, texts, created, disposed }
  }

  test('prepend, move and removal keep the rows, and the index is the current position', () => {
    const list = signal([item('a'), item('b')])
    const t = keyed(list)
    const [a, b] = t.out()
    expect(t.texts()).toEqual(['a@0', 'b@1'])
    list.value = [item('z'), ...list.value]
    expect(t.texts()).toEqual(['z@0', 'a@1', 'b@2'])
    list.value = [item('b'), item('z'), item('a')]
    expect(t.texts()).toEqual(['b@0', 'z@1', 'a@2'])
    expect(t.out()[0]).toBe(b)
    expect(t.out()[2]).toBe(a)
    list.value = [item('a')]
    expect(t.texts()).toEqual(['a@0'])
    expect(t.created).toEqual(['a', 'b', 'z'])
    expect(t.disposed.sort()).toEqual(['b', 'z'])
    list.value = []
    expect(read(t.view)).toBe('empty')
  })

  test('a new object with the same key updates the row in place', () => {
    const list = signal([item('a', 'Ada'), item('b', 'Bea')])
    const t = keyed(list)
    const before = t.out()
    list.value = [item('a', 'Ada L.'), item('b', 'Bea')]
    expect(t.texts()).toEqual(['Ada L.@0', 'Bea@1'])
    expect(t.out()[0]).toBe(before[0])
    expect(t.created).toEqual(['a', 'b'])
    expect(t.disposed).toEqual([])
  })

  test('repeated keys get a row each, matched in order', () => {
    const list = signal([item('a', 'first'), item('a', 'second'), item('b')])
    const t = keyed(list)
    const [first, second] = t.out()
    expect(t.texts()).toEqual(['first@0', 'second@1', 'b@2'])
    list.value = [item('b'), item('a', 'one'), item('a', 'two')]
    expect(t.texts()).toEqual(['b@0', 'one@1', 'two@2'])
    expect(t.out()[1]).toBe(first)
    expect(t.out()[2]).toBe(second)
    list.value = [item('a', 'only')]
    expect(t.out()[0]).toBe(first)
    expect(t.created).toEqual(['a', 'a', 'b'])
    expect(t.disposed.sort()).toEqual(['a', 'b'])
  })

  test('without a key: identity, and the index is the position when the row was created', () => {
    const a = item('a')
    const b = item('b')
    const list = signal([a, b])
    const view = createRoot(() =>
      For({
        get each() {
          return list.value
        },
        children: (x: Item, i: number) => `${x.id}${i}`,
      }),
    )
    expect(read(view)).toEqual(['a0', 'b1'])
    list.value = [b, a]
    expect(read(view)).toEqual(['b1', 'a0'])
  })
})

describe('For over a `reactive` list that is changed in place', () => {
  interface Item {
    id: string
  }
  const items = (ids: string): Item[] => [...ids].map((id) => ({ id }))

  const changes: [string, (list: Item[]) => unknown][] = [
    ['push', (list) => list.push(...items('de'))],
    ['pop', (list) => list.pop()],
    ['shift', (list) => list.shift()],
    ['unshift', (list) => list.unshift(...items('d'))],
    ['splice', (list) => list.splice(1, 1, ...items('de'))],
    ['sort', (list) => list.sort((x, y) => (x.id < y.id ? 1 : -1))],
    ['reverse', (list) => list.reverse()],
    ['fill', (list) => list.fill({ id: 'd' }, 1)],
    ['copyWithin', (list) => list.copyWithin(0, 1)],
    ['an item', (list) => Object.assign(list, { 1: { id: 'd' } })],
    ['an item after the last', (list) => Object.assign(list, { 3: { id: 'd' } })],
    ['a shorter length', (list) => Object.assign(list, { length: 1 })],
    ['no length', (list) => Object.assign(list, { length: 0 })],
  ]

  for (const [name, change] of changes)
    test(name, () => {
      const state = reactive({ list: items('abc') })
      const byItem = createRoot(() =>
        For({
          get each() {
            return state.list
          },
          children: (x) => x.id,
        }),
      )
      const byKey = createRoot(() =>
        For({
          get each() {
            return state.list
          },
          key: (x) => x.id,
          children: (x) => () => x().id,
        }),
      )
      const shown = (): string[] =>
        [byItem, byKey].map((view) => {
          const out = read(view)
          return Array.isArray(out) ? out.map(read).join('') : ''
        })
      expect(shown()).toEqual(['abc', 'abc'])
      const plain = items('abc')
      change(plain)
      change(state.list)
      const ids = plain.map((x) => x.id).join('')
      expect(shown()).toEqual([ids, ids])
    })

  test('the rows that stay are the same rows', () => {
    const state = reactive({ list: items('abc') })
    const made: string[] = []
    const gone: string[] = []
    const row = (id: string): (() => string) => {
      made.push(id)
      onCleanup(() => gone.push(id))
      return () => id
    }
    const view = createRoot(() =>
      For({
        get each() {
          return state.list
        },
        children: (x) => row(x.id),
      }),
    )
    const rows = (): unknown[] => {
      const out = read(view)
      return Array.isArray(out) ? out : []
    }
    const [a, b, c] = rows()
    state.list.push({ id: 'd' })
    state.list.reverse()
    expect([rows()[1] === c, rows()[2] === b, rows()[3] === a]).toEqual([true, true, true])
    state.list = state.list.filter((x) => x.id !== 'b')
    expect([rows()[1] === c, rows()[2] === a]).toEqual([true, true])
    expect(made).toEqual(['a', 'b', 'c', 'd'])
    expect(gone).toEqual(['b'])
  })
})
