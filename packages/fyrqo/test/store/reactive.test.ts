import '../dom/setup.ts'

import { describe, expect, test } from 'bun:test'
import { deserialize as parse } from '#config/serial'
import { computed, effect } from '#core'
import {
  defineStore,
  draft,
  history,
  reactive,
  set,
  toRaw,
  useStore,
} from '../../src/store/index.ts'
import { at, type Row, row, texts, uid } from './rows.ts'

describe('a change tells what read it, and nothing else', () => {
  /** Each change with the names of the readers that run again after it. */
  function table<T extends object>(
    start: () => T,
    readers: Record<string, (state: T) => unknown>,
    changes: Record<string, [change: (state: T) => unknown, told: string]>,
  ): void {
    for (const [name, [change, told]] of Object.entries(changes))
      test(name, () => {
        const state = reactive(start())
        const ran: string[] = []
        for (const [reader, read] of Object.entries(readers))
          effect(() => {
            read(state)
            ran.push(reader)
          })
        ran.length = 0
        change(state)
        const names = Object.keys(readers)
        ran.sort((x, y) => names.indexOf(x) - names.indexOf(y))
        expect(ran.join(' ')).toBe(told)
      })
  }

  describe('a list', () =>
    table(
      () => [1, 2, 3],
      {
        first: (l) => l[0],
        last: (l) => l[2],
        length: (l) => l.length,
        keys: (l) => Object.keys(l),
        in: (l) => 3 in l,
        find: (l) => l.find((n) => n === 1),
        search: (l) => l.includes(3),
        map: (l) => l.map(String),
        'for…of': (l) => [...l],
      },
      {
        'the same item again': [(l) => Object.assign(l, { 0: 1 }), ''],
        'another item': [(l) => Object.assign(l, { 0: 9 }), 'first find search map for…of'],
        'one that find does not reach': [
          (l) => Object.assign(l, { 2: 9 }),
          'last search map for…of',
        ],
        'an item after the last': [
          (l) => Object.assign(l, { 3: 4 }),
          'length keys in find search map for…of',
        ],
        push: [(l) => l.push(4), 'length keys in find search map for…of'],
        pop: [(l) => l.pop(), 'last length keys find search map for…of'],
        'a shorter length': [
          (l) => Object.assign(l, { length: 1 }),
          'last length keys find search map for…of',
        ],
        'the same length': [(l) => Object.assign(l, { length: 3 }), ''],
        'sorted as it was': [(l) => l.sort(), ''],
        'nothing taken out': [(l) => l.splice(1, 0), ''],
        reverse: [(l) => l.reverse(), 'first last find search map for…of'],
      },
    ))

  const KEY = Symbol('key')
  interface Fields {
    a?: number
    b?: number
    [KEY]?: number
  }
  describe('an object', () =>
    table<Fields>(
      () => ({ a: 1, [KEY]: 1 }),
      {
        a: (o) => o.a,
        b: (o) => o.b,
        'b in': (o) => 'b' in o,
        symbol: (o) => o[KEY],
        keys: (o) => Object.keys(o),
      },
      {
        'the same value again': [(o) => Object.assign(o, { a: 1 }), ''],
        'another value': [(o) => Object.assign(o, { a: 2 }), 'a'],
        'a new key, also with nothing in it': [
          (o) => Object.assign(o, { b: undefined }),
          'b b in keys',
        ],
        'a deleted key': [(o) => Reflect.deleteProperty(o, 'a'), 'a keys'],
        'a key it does not have deleted': [(o) => Reflect.deleteProperty(o, 'b'), ''],
        'a symbol': [(o) => Object.assign(o, { [KEY]: 2 }), 'symbol'],
      },
    ))

  describe('a Map', () =>
    table(
      () => new Map([['a', 1]]),
      {
        get: (m) => m.get('a'),
        has: (m) => m.has('b'),
        size: (m) => m.size,
        keys: (m) => [...m.keys()],
        values: (m) => [...m.values()],
        forEach: (m) => m.forEach(String),
      },
      {
        'the same value again': [(m) => m.set('a', 1), ''],
        'another value': [(m) => m.set('a', 2), 'get values forEach'],
        'a new key': [(m) => m.set('b', 1), 'has size keys values forEach'],
        'a deleted key': [(m) => m.delete('a'), 'get size keys values forEach'],
        'a key it does not have deleted': [(m) => m.delete('b'), ''],
        clear: [(m) => m.clear(), 'get size keys values forEach'],
      },
    ))

  describe('a Set', () =>
    table(
      () => new Set<number>(),
      { has: (s) => s.has(1), size: (s) => s.size, values: (s) => [...s] },
      {
        add: [(s) => s.add(1), 'has size values'],
        'clear with nothing in it': [(s) => s.clear(), ''],
      },
    ))
})

describe('what a method hands out is the row of the state', () => {
  const rows: Record<string, (list: Row[]) => unknown> = {
    at: (l) => l.at(0),
    find: (l) => l.find(() => true),
    pop: (l) => l.pop(),
    splice: (l) => l.splice(0, 1)[0],
    filter: (l) => l.filter(() => true)[0],
    slice: (l) => l.slice(0, 1)[0],
    'reduce without a start': (l) => l.reduce((_, r) => r),
    'reduce of one row': (l) => {
      l.pop()
      return l.reduce((_, r) => r)
    },
    'the callback of map': (l) => l.map((r) => r)[0],
    'the callback of sort': (l) => {
      let seen: unknown
      l.sort((r) => {
        seen = r
        return 0
      })
      return seen
    },
    'forEach of a Map': (l) => {
      let seen: unknown
      reactive(new Map([['a', at(l, 0)]])).forEach((r) => {
        seen = r
      })
      return seen
    },
  }
  for (const [name, get] of Object.entries(rows))
    test(name, () => {
      const list = reactive([row('a'), row('b')])
      const [a, b] = list
      const got = get(list)
      expect(got === a || got === b).toBe(true)
    })

  const recipes: Record<string, (rows: Row[]) => void> = {
    'for…of': (rows) => {
      for (const r of rows) r.qty = 9
    },
    map: (rows) => {
      rows.map((r) => {
        r.qty = 9
        return r
      })
    },
    'indexOf and splice': (rows) => {
      rows.splice(rows.indexOf(at(rows, 1)), 1)
      rows.push(row('c'))
    },
    'sort after a change': (rows) => {
      at(rows, 0).qty = 9
      rows.sort((x, y) => y.text.localeCompare(x.text))
    },
  }
  for (const [name, recipe] of Object.entries(recipes))
    test(`a draft of a state is changed with ${name}: the state stays`, () => {
      const list = reactive([row('a'), row('b')])
      const next = draft<Row[]>((rows) => {
        recipe(rows)
        return undefined
      })(list)
      const want = [row('a'), row('b')]
      recipe(want)
      expect([texts(next), texts(list)]).toEqual([texts(want), 'a1,b1'])
    })

  test('functions in a list are items, not methods', () => {
    const list = reactive<(() => string)[]>([() => 'a'])
    const first = computed(() => at(list, 0)())
    expect(first.value).toBe('a')
    list[0] = () => 'b'
    expect(first.value).toBe('b')
  })

  test('a Map stays a Map to who asks', () => {
    const map = reactive(new Map([['a', 1]]))
    const seen: unknown[] = []
    map.forEach(function (this: unknown, ...args: unknown[]) {
      seen.push(this, ...args)
    }, 'self')
    expect(seen.map((v) => (v === map ? 'the map' : v))).toEqual(['self', 1, 'a', 'the map'])
    expect([map instanceof Map, map.constructor, Reflect.get(map, 'add')]).toEqual([
      true,
      Map,
      undefined,
    ])
    const insert: unknown = Reflect.get(map, 'getOrInsert')
    // Not in every engine yet.
    if (typeof insert !== 'function') return
    let runs = 0
    effect(() => {
      runs++
      Reflect.apply(insert, map, ['b', 2])
    })
    expect([runs, map.get('b')]).toEqual([1, 2])
  })
})

describe('what the app gives a state stays as it is', () => {
  test('a constant to start from is not changed, and starts the state again', () => {
    const EMPTY = { name: '', address: { city: '' }, items: [row('pen')] }
    const form = reactive(EMPTY)
    for (const city of ['Paris', 'Rome']) {
      form.name = 'Ada'
      form.address.city = city
      at(form.items, 0).qty = 9
      form.items.push(row('ink'))
      expect(EMPTY).toEqual({ name: '', address: { city: '' }, items: [row('pen')] })
      set(form, EMPTY)
      expect(toRaw(form)).toEqual(EMPTY)
    }
    form.address.city = 'Oslo'
    form.address = EMPTY.address
    form.address.city += '!'
    expect([form.address.city, EMPTY.address.city]).toEqual(['!', ''])
  })

  test('nor is what is put in later, in any way', () => {
    const [a, b, c, d, e, f] = 'abcdef'.split('').map((text) => ({ text, more: { n: 0 } }))
    const state = reactive({
      one: a,
      rows: [b],
      byId: new Map([['c', c]]),
      set: new Set([d]),
    })
    state.rows.push(e)
    state.rows.unshift(e)
    state.one = f
    state.byId.set('f', f)
    set(state.rows, [b, c, d])
    for (const r of [state.one, ...state.rows, ...state.byId.values(), ...state.set])
      if (r) r.more.n++
    for (const given of [a, b, c, d, e, f]) expect(given?.more.n).toBe(0)
  })

  test('a frozen constant works like any other', () => {
    const START = Object.freeze({ list: Object.freeze([1]), who: Object.freeze({ name: 'Ada' }) })
    const state = reactive<{ list: readonly number[]; who: { name: string } }>(START)
    state.who.name = 'Bea'
    state.list = [...state.list, 2]
    expect(toRaw(state)).toEqual({ list: [1, 2], who: { name: 'Bea' } })
    // A state that is frozen itself refuses, as any frozen object.
    Object.freeze(state.who)
    expect(() => Object.assign(state.who, { name: 'Cy' })).toThrow(TypeError)
    expect(() => Object.assign(state.who, { age: 1 })).toThrow(TypeError)
  })

  test('two states from one constant share nothing', () => {
    const DEFAULTS = { tags: ['a'], who: { name: '' } }
    const [one, two] = [reactive(DEFAULTS), reactive(DEFAULTS)]
    one.tags.push('b')
    one.who.name = 'Ada'
    expect(toRaw(two)).toEqual({ tags: ['a'], who: { name: '' } })
  })

  test('one object given to two places is one object in the state too', () => {
    const state = reactive<{ rows: Row[]; current: Row | null }>({ rows: [], current: null })
    const added = row('new')
    state.rows.push(added)
    state.current = added
    state.current.qty = 5
    expect(at(state.rows, 0)).toBe(state.current)
    expect(at(state.rows, 0).qty).toBe(5)
    // A list made of the same constants again has the same rows.
    const ALL = [row('a'), row('b')]
    state.rows = ALL.filter((r) => r.text === 'b')
    const b = at(state.rows, 0)
    state.rows = ALL.filter(() => true)
    expect(at(state.rows, 1)).toBe(b)
    // Given again after the state's copy got another tag, the two hold the same one again.
    const tag = { name: 'x' }
    const tagged = { tag }
    const two = reactive({ tagged, tag })
    two.tagged.tag = { name: 'x' }
    Object.assign(two, { tagged, tag })
    expect(two.tagged.tag).toBe(two.tag)
  })

  test('an object the app gave is found by itself, and taken as it is now when it is given again', () => {
    const [pen, ink] = [row('pen'), row('ink')]
    const state = reactive({ rows: [pen], picked: new Set([pen]), notes: new Map([[pen, 'blue']]) })
    expect([state.rows.indexOf(pen), state.picked.has(pen), state.notes.get(pen)]).toEqual([
      0,
      true,
      'blue',
    ])
    at(state.rows, 0).qty = 2
    state.picked.add(pen)
    state.notes.delete(pen)
    expect([state.picked.size, state.notes.size]).toEqual([1, 0])
    const list = [pen]
    state.rows = list
    list.push(ink)
    state.rows = list
    expect(texts(state.rows)).toBe('pen1,ink1')
    pen.qty = 5
    state.rows = list
    expect(texts(state.rows)).toBe('pen5,ink1')
  })

  test('an object that holds itself', () => {
    interface Node {
      name: string
      self?: Node
    }
    const node: Node = { name: 'a' }
    node.self = node
    const store = useStore(defineStore(uid('node'), () => ({ top: reactive({ node }) })))
    store.top.node = node
    expect(store.top.node.self).toBe(store.top.node)
    const next: Node = { name: 'b' }
    next.self = next
    set(store.top, { node: next })
    expect([store.top.node.self?.self?.name, store.top.node.self === store.top.node]).toEqual([
      'b',
      true,
    ])
    store.$reset()
    expect([store.top.node.self?.name, store.$dirty.value]).toEqual(['a', false])
  })

  test('an object of another state is shared when it is put in, and copied by set', () => {
    const source = reactive({ user: { name: 'Ada' }, rows: [row('a'), row('b'), row('c')] })
    const form = reactive({ user: { name: '' }, rows: [row('')] })
    const { user } = form
    set(form, source)
    expect([form.user === user, form.user.name, texts(form.rows)]).toEqual([
      true,
      'Ada',
      'a1,b1,c1',
    ])
    form.user.name = 'Bea'
    at(form.rows, 2).qty = 5
    expect([source.user.name, texts(source.rows)]).toEqual(['Ada', 'a1,b1,c1'])
    const view = reactive({ selected: at(source.rows, 1) })
    at(source.rows, 1).qty = 7
    expect(view.selected.qty).toBe(7)
    // Another row is selected: that one, and nothing is written over the first.
    set(view, { selected: at(source.rows, 2) })
    expect([view.selected === source.rows[2], texts(source.rows)]).toEqual([true, 'a1,b7,c1'])
    set(form, { ...source })
    form.user.name = 'Cy'
    expect(source.user.name).toBe('Ada')
  })
})

describe('a row that was read and is put back is the same row', () => {
  const state = () =>
    reactive({ rows: [row('a'), row('b'), row('c'), row('d')], selected: row('') })

  test('filter, spread, map, slice and sort keep the rows: a selected one is found and removed', () => {
    const s = state()
    const [, b, c] = s.rows
    s.selected = at(s.rows, 1)
    expect(s.selected).toBe(at(s.rows, 1))
    s.rows = s.rows.filter((r) => r.text !== 'a')
    s.rows = [...s.rows, row('e')]
    s.rows = s.rows.map((r) => r)
    s.rows = [...s.rows].sort((x, y) => y.text.localeCompare(x.text))
    s.rows = s.rows.slice()
    expect(texts(s.rows)).toBe('e1,d1,c1,b1')
    expect([s.rows.indexOf(s.selected), s.rows.includes(s.selected)]).toEqual([3, true])
    expect([at(s.rows, 3) === b, at(s.rows, 2) === c]).toEqual([true, true])
    expect(new Set([b]).has(at(s.rows, 3))).toBe(true)
    s.rows.splice(s.rows.indexOf(s.selected), 1)
    expect(texts(s.rows)).toBe('e1,d1,c1')
    s.rows = s.rows.filter((r) => r !== c)
    expect(texts(s.rows)).toBe('e1,d1')
  })

  test('what is behind the state is plain data, however often it was written', () => {
    const s = reactive({ rows: [row('a'), row('b')], byId: new Map([['a', row('a')]]) })
    for (let i = 0; i < 50; i++) {
      s.rows = s.rows.filter(() => true)
      s.byId = new Map([...s.byId, ['b', at(s.rows, 1)]])
      Object.assign(s, { ...s })
    }
    const copy = structuredClone(toRaw(s))
    expect(copy).toEqual({
      rows: [row('a'), row('b')],
      byId: new Map([
        ['a', row('a')],
        ['b', row('b')],
      ]),
    })
  })

  test('in a new object, a Map or a Set too, and what follows a row goes on following it', () => {
    const s = reactive({ form: { title: '', rows: [row('a'), row('b')] }, picked: new Set<Row>() })
    const b = at(s.form.rows, 1)
    const qty = computed(() => b.qty)
    s.form = { ...s.form, title: 'new' }
    s.picked = new Set([...s.picked, b])
    expect([at(s.form.rows, 1) === b, s.picked.has(b)]).toEqual([true, true])
    at(s.form.rows, 1).qty = 7
    expect([qty.value, [...s.picked].map((r) => r.qty)]).toEqual([7, [7]])
  })
})

describe('Map and Set', () => {
  const readers: Record<string, (m: Map<string, number>) => unknown> = {
    get: (m) => m.get('a'),
    values: (m) => [...m.values()],
    entries: (m) => [...m.entries()],
    'for … of': (m) => [...m],
    forEach: (m) => {
      const out: unknown[] = []
      m.forEach((v, k) => {
        out.push(k, v)
      })
      return out
    },
    'new Map': (m) => new Map(m),
    'Array.from': (m) => Array.from(m, ([, v]) => v),
  }
  for (const [name, read] of Object.entries(readers))
    test(`a changed value reaches what read the Map with ${name}`, () => {
      const map = reactive(new Map([['a', 1]]))
      const seen = computed(() => read(map))
      expect(seen.value).toEqual(read(new Map([['a', 1]])))
      map.set('a', 5)
      expect(seen.value).toEqual(read(new Map([['a', 5]])))
      map.set('b', 2)
      map.delete('a')
      expect(seen.value).toEqual(read(new Map([['b', 2]])))
    })

  test('the methods that compare Sets follow it too', () => {
    const tags = reactive(new Set(['a']))
    const union: unknown = Reflect.get(tags, 'union')
    // Not in every engine yet.
    if (typeof union !== 'function') return
    const all = computed(() => [...Reflect.apply(union, tags, [new Set(['z'])])])
    expect(all.value).toEqual(['a', 'z'])
    tags.add('b')
    expect(all.value).toEqual(['a', 'b', 'z'])
  })

  test('a store sees, saves and resets a field that is one', async () => {
    const id = uid('cart')
    const setup = () => ({ qty: reactive(new Map([['pen', 1]])), tags: reactive(new Set(['a'])) })
    const store = useStore(defineStore(id, setup, { persist: true }))
    await store.$ready
    let heard = 0
    store.$subscribe(() => {
      heard++
    })
    store.qty.set('pen', 4)
    expect([store.$dirty.value, heard]).toEqual([true, 1])
    await Bun.sleep(5)
    const saved: unknown = parse(JSON.parse(localStorage.getItem(`fyrqo:${id}`) ?? '{}').d)
    expect(saved).toEqual({ qty: new Map([['pen', 4]]), tags: new Set(['a']) })
    store.tags.clear()
    store.$reset()
    expect(store.$snapshot()).toEqual({ qty: new Map([['pen', 1]]), tags: new Set(['a']) })
    expect(store.$dirty.value).toBe(false)
  })

  test('objects in a Set changed and changed back: nothing differs from the start', () => {
    const picked = { set: new Set([row('a')]), map: new Map([[row('key'), row('b')]]) }
    const store = useStore(defineStore(uid('picked'), () => ({ picked: reactive(picked) })))
    const [first] = store.picked.set
    if (first) first.qty = 2
    expect(store.$dirty.value).toBe(true)
    if (first) first.qty = 1
    expect(store.$dirty.value).toBe(false)
  })
})

describe('code in a state', () => {
  test('getters and setters stay what they are, in rows too', () => {
    const priced = (qty: number) => ({
      qty,
      get total(): number {
        return this.qty * 2
      },
      set half(v: number) {
        this.qty = v * 2
      },
    })
    const state = reactive({ rows: [priced(1), priced(2)] })
    const total = computed(() => state.rows.reduce((sum, r) => sum + r.total, 0))
    expect(total.value).toBe(6)
    at(state.rows, 0).qty = 5
    expect(total.value).toBe(14)
    at(state.rows, 1).half = 5
    expect(total.value).toBe(30)
    state.rows = state.rows.filter((r) => r.qty > 5)
    at(state.rows, 0).qty = 1
    expect(total.value).toBe(2)
  })

  test('undone, a row with a getter still computes it', () => {
    const line = (qty: number) => ({
      qty,
      get total(): number {
        return this.qty * 2
      },
    })
    const store = useStore(
      defineStore(uid('lines'), () => ({ doc: reactive({ lines: [line(1), line(2)] }) }), {
        history: history({ groupMs: 0 }),
      }),
    )
    at(store.doc.lines, 0).qty = 3
    store.doc.lines.shift()
    store.$undo()
    store.$undo()
    at(store.doc.lines, 0).qty = 10
    expect(store.doc.lines.map((l) => l.total)).toEqual([20, 4])
    // A plain copy has what it gave then.
    expect(Bun.inspect(store.$snapshot())).toContain('total: 20')
  })

  test('a list keeps the names it has besides its items', () => {
    const data = Object.assign([row('a')], { columns: ['text', 'qty'] })
    const state = reactive({ data })
    state.data.push(row('b'))
    expect([state.data.columns, state.data.length, data.length]).toEqual([['text', 'qty'], 2, 1])
    set(state.data, [row('c')])
    expect([texts(state.data), state.data.columns]).toEqual(['c1', ['text', 'qty']])
  })

  test('an object of a class keeps its methods and getters, and a hidden property stays hidden', () => {
    class Cart {
      rows: Row[] = []
      add(r: Row): void {
        this.rows.push(r)
      }
      get total(): number {
        return this.rows.reduce((sum, r) => sum + r.qty, 0)
      }
    }
    const given = new Cart()
    const cart = reactive(given)
    const total = computed(() => cart.total)
    expect(total.value).toBe(0)
    cart.add(row('a', 2))
    expect([total.value, cart instanceof Cart, given.rows.length]).toEqual([2, true, 0])
    const state = reactive({ user: Object.defineProperty({ name: 'Ada' }, 'token', { value: 7 }) })
    expect([Reflect.get(state.user, 'token'), Object.keys(state.user)]).toEqual([7, ['name']])
  })

  test('a setter of a class, or of one it extends, tells the readers of what it writes', () => {
    class Person {
      first = 'Ada'
      address = { city: 'London' }
      set city(value: string) {
        this.address.city = value
      }
    }
    class Author extends Person {
      get name(): string {
        return this.first
      }
      set name(value: string) {
        this.first = value.trim()
      }
    }
    const given = new Author()
    const author = reactive(given)
    const seen: string[] = []
    const stop = effect(() => void seen.push(`${author.name} in ${author.address.city}`))
    author.name = ' Grace '
    author.city = 'Arlington'
    stop()
    expect(seen).toEqual(['Ada in London', 'Grace in London', 'Grace in Arlington'])
    expect([Object.keys(author), given.first]).toEqual([['first', 'address'], 'Ada'])
    // A field that happens to have the name of what every object has is a field.
    const odd: Record<string, unknown> = reactive({})
    Reflect.set(odd, 'valueOf', 'text')
    Reflect.set(odd, '__proto__', { admin: true })
    expect([Reflect.get(odd, 'valueOf'), odd.admin]).toEqual(['text', undefined])
  })

  test('a Map of a class keeps its methods and fields', () => {
    class Stock extends Map<string, number> {
      unit = 'kg'
      get total(): string {
        return `${[...this.values()].reduce((sum, n) => sum + n, 0)} ${this.unit}`
      }
      override get(name: string): number {
        return super.get(name) ?? 0
      }
    }
    const id = uid('stock')
    const store = useStore(defineStore(id, () => ({ stock: reactive(new Stock([['tea', 1]])) })))
    const total = computed(() => store.stock.total)
    expect(total.value).toBe('1 kg')
    store.stock.set('rice', 2)
    expect([total.value, store.$dirty.value]).toEqual(['3 kg', true])
    expect([store.stock.get('rice'), store.stock.get('salt')]).toEqual([2, 0])
    store.$reset()
    expect([total.value, store.$dirty.value]).toEqual(['1 kg', false])
  })
})

describe('set', () => {
  test('without ids, rows of the state that are in the value stay the same rows', () => {
    const rows = reactive([row('a'), row('b'), row('c')])
    const [a, b, c] = rows
    set(rows, [row('new'), ...rows.filter((r) => r !== b)])
    expect(texts(rows)).toBe('new1,a1,c1')
    expect([rows[1] === a, rows[2] === c, b?.text]).toEqual([true, true, 'b'])
  })

  test('data with ids is written into the rows it stands for; equal data tells nobody', () => {
    const state = reactive({ rows: [1, 2, 3].map((id) => ({ id, qty: 1 })) })
    const [one, , three] = state.rows
    let runs = 0
    effect(() => {
      JSON.stringify([state, state.rows.map((r) => Object.entries(r))])
      runs++
    })
    set(state, { rows: [1, 2, 3].map((id) => ({ id, qty: 1 })) })
    expect(runs).toBe(1)
    const answer = { rows: [3, 4, 1].map((id) => ({ id, qty: id })) }
    set(state, answer)
    expect(runs).toBe(2)
    expect([state.rows[0] === three, state.rows[2] === one, three?.qty]).toEqual([true, true, 3])
    at(state.rows, 1).qty = 0
    expect(answer.rows[1]).toEqual({ id: 4, qty: 4 })
  })

  test('an older row inside a new object is that row again, as it was then', () => {
    const store = useStore(
      defineStore(uid('mail'), () => ({ doc: reactive({ inbox: [row('a')] }) })),
    )
    const a = at(store.doc.inbox, 0)
    const before = store.$snapshot().doc
    a.qty = 5
    const doc: Record<string, unknown> = store.doc
    set(doc, { inbox: [], archive: { mail: before } })
    expect(toRaw(doc)).toEqual({ inbox: [], archive: { mail: { inbox: [row('a')] } } })
    a.qty = 7
    expect(toRaw(doc)).toEqual({ inbox: [], archive: { mail: { inbox: [row('a', 7)] } } })
  })

  test('a plain object is written into as well', () => {
    const plain = { rows: [{ ...row('a'), id: 1 }], who: { name: 'Ada' }, old: 1 }
    const value = {
      rows: [
        { ...row('b'), id: 2 },
        { ...row('c'), id: 1 },
      ],
      who: { name: 'Bea' },
    }
    set(plain, value)
    expect<object>(plain).toEqual(value)
  })

  test('an id counts in its list: a field is not written into another one with the same id', () => {
    const state = reactive<Record<string, { id: number; name: string } | null>>({
      user: { id: 1, name: 'Ada' },
      post: { id: 1, name: 'Hello' },
    })
    const { user, post } = state
    set(state, { user: { id: 1, name: 'Bea' }, post: null, author: { id: 1, name: 'Cy' } })
    expect([state.user === user, user?.name, post?.name]).toEqual([true, 'Bea', 'Hello'])
  })

  test('two rows with one id stay two rows; a value of another kind changes nothing', () => {
    const rows = reactive([row('a'), row('b')].map((r) => ({ ...r, id: 1 })))
    const before = [...rows]
    set(rows, [
      { id: 1, text: 'c', qty: 1 },
      { id: 1, text: 'd', qty: 1 },
    ])
    expect([texts(rows), rows.every((r, i) => r === before[i])]).toEqual(['c1,d1', true])
    set(rows, { length: 0 })
    set(rows, null)
    expect(texts(rows)).toBe('c1,d1')
    const list = reactive<number[]>([1])
    set(list, new Array(3))
    expect(list.length).toBe(3)
  })

  test('an effect that writes a state does not follow it', () => {
    const start: { old?: number } = { old: 1 }
    const state = reactive({
      ...start,
      n: 0,
      list: [0],
      rows: [row('a', 2), row('b')],
      map: new Map([['a', 0]]),
      tags: new Set(['x']),
    })
    // Something reads all of it.
    const all = computed(() => [JSON.stringify(state), [...state.map], [...state.tags]])
    effect(() => void all.value)
    let runs = 0
    effect(() => {
      runs++
      state.n = 1
      delete state.old
      state.list.push(1)
      state.rows.sort((a, b) => a.qty - b.qty)
      state.map.set('a', 1)
      state.tags.clear()
      set(state.list, [7, 8])
    })
    state.n = 2
    for (const r of state.rows) r.qty = 3
    state.list.push(9)
    state.map.set('a', 2)
    state.tags.add('y')
    expect([runs, state.n, [...state.list], texts(state.rows)]).toEqual([1, 2, [7, 8, 9], 'b3,a3'])
    expect([state.map.get('a'), [...state.tags], 'old' in state]).toEqual([2, ['y'], false])
  })
})

describe('after undo, revert and reset every row is live', () => {
  const editor = () => {
    const rows = [row('a'), row('b'), row('c')]
    const store = useStore(
      defineStore(uid('editor'), () => ({ form: reactive({ rows }) }), {
        history: history({ groupMs: 0 }),
      }),
    )
    return store
  }
  const back = {
    $undo: (s: ReturnType<typeof editor>) => s.$undo(),
    $revert: (s: ReturnType<typeof editor>) => s.$revert(),
    $reset: (s: ReturnType<typeof editor>) => s.$reset(),
  }
  for (const [name, restore] of Object.entries(back))
    for (const i of [0, 1, 2])
      test(`${name} brings a deleted row back; then row ${i} is changed`, () => {
        const store = editor()
        for (const deleted of [0, 2]) {
          store.form.rows.splice(deleted, 1)
          restore(store)
          expect([texts(store.form.rows), store.$dirty.value]).toEqual(['a1,b1,c1', false])
          at(store.form.rows, i).qty = 9
          expect(store.$dirty.value).toBe(true)
          expect(Object.keys(store.$changes())).toEqual(['form.rows'])
          restore(store)
          expect([texts(store.form.rows), store.$dirty.value]).toEqual(['a1,b1,c1', false])
        }
      })

  test('$commit makes a new start that later changes leave alone', () => {
    const store = editor()
    at(store.form.rows, 0).qty = 2
    store.$commit()
    store.form.rows.push(row('d'))
    at(store.form.rows, 0).qty = 3
    store.$revert()
    expect(texts(store.form.rows)).toBe('a2,b1,c1')
    at(store.form.rows, 1).qty = 5
    store.$revert()
    expect(texts(store.form.rows)).toBe('a2,b1,c1')
    store.$reset()
    expect(texts(store.form.rows)).toBe('a1,b1,c1')
  })

  test('the rows that stayed are the same objects, without ids too', () => {
    const store = editor()
    const [a, b, c] = store.form.rows
    store.form.rows.shift()
    store.$undo()
    expect([...store.form.rows].map((r, i) => r === [a, b, c][i])).toEqual([true, true, true])
  })
})
