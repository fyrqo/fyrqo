import '../dom/setup.ts'

import { describe, expect, test } from 'bun:test'
import { computed, signal } from '#core'
import { defineStore, mutation, reactive, set, toRaw, useStore } from '../../src/store/index.ts'
import { UNDO } from '../../src/store/shape.ts'
import { at, type Row, row, texts, uid } from './rows.ts'

describe('an optimistic update that the server refuses', () => {
  interface State {
    title: string
    rows: Row[]
    byId: Map<string, Row>
    tags: Set<string>
    note?: string
    added?: number
  }
  const start = (): State => ({
    title: 'one',
    rows: [row('a'), row('b'), row('c')],
    byId: new Map([['a', row('a')]]),
    tags: new Set(['x', 'y']),
    note: 'n',
  })
  const refused = <T>(optimistic: (input: T) => void, ms = 1) =>
    mutation(
      async (_: T) => {
        await Bun.sleep(ms)
        throw new Error('refused')
      },
      { optimistic },
    )
  const updates: Record<string, (s: State) => void> = {
    'a field': (s) => {
      s.title = 'two'
    },
    'a new key': (s) => {
      s.added = 1
      s.added++
    },
    'a deleted key': (s) => {
      delete s.note
    },
    'a field of a row': (s) => {
      at(s.rows, 1).qty = 9
    },
    push: (s) => {
      s.rows.push(row('d'), row('e'))
    },
    'splice and sort': (s) => {
      s.rows.splice(0, 1)
      s.rows.sort((x, y) => y.text.localeCompare(x.text))
    },
    'an emptied list': (s) => {
      s.rows.length = 0
    },
    'an item in its place': (s) => {
      s.rows[0] = row('z')
    },
    'a list written again': (s) => {
      s.rows = s.rows.filter((r) => r.text !== 'b')
    },
    'a Map': (s) => {
      s.byId.set('a', row('z'))
      s.byId.set('b', row('b'))
    },
    'a cleared Map': (s) => {
      s.byId.clear()
    },
    'a Set': (s) => {
      s.tags.delete('x')
      s.tags.add('z')
    },
    set: (s) => {
      set(s, { ...start(), title: 'three', rows: [row('q')] })
    },
    'several at once': (s) => {
      s.rows.push(row('d'))
      at(s.rows, 3).qty = 4
      s.title = `${s.rows.length}`
      s.rows.reverse()
    },
  }
  for (const [name, update] of Object.entries(updates))
    test(`${name}: everything is as before`, async () => {
      const state = reactive(start())
      const rows = [...state.rows]
      const shown = computed(() => [JSON.stringify(state), [...state.byId], [...state.tags]])
      const before = shown.value
      const save = refused<State>(update)
      const run = save.run(state)
      expect(shown.value).not.toEqual(before)
      await run
      expect(save.error.value).toBeInstanceOf(Error)
      expect(toRaw(state)).toEqual(start())
      expect(Object.keys(state)).toEqual(Object.keys(start()))
      expect([...state.tags]).toEqual(['x', 'y'])
      expect(shown.value).toEqual(before)
      expect(state.rows.every((r, i) => r === rows[i])).toBe(true)
    })

  test('what was changed meanwhile stays, and only its own change goes', async () => {
    const state = reactive({ ...start(), count: 0, log: ['a', 'b'], twice: ['a', 'a', 'b'] })
    const save = refused<string>((text) => {
      state.rows.push(row(text))
      state.byId.set(text, row(text))
      state.title = text
      state.count++
      state.log.push('a')
      state.twice.shift()
    })
    const run = save.run('mine')
    state.rows.push(row('other'))
    state.rows.shift()
    state.byId.set('other', row('other'))
    state.byId.delete('a')
    state.title = 'typed'
    delete state.note
    state.log.push('c')
    state.twice.push('c')
    await run
    expect(texts(state.rows)).toBe('b1,c1,other1')
    expect([...state.byId.keys()]).toEqual(['other'])
    expect([state.title, 'note' in state, state.count]).toEqual(['typed', false, 0])
    expect([state.log.join(), state.twice.join()]).toEqual(['a,b,c', 'a,a,b,c'])
  })

  test('what it replaced is back, with what was changed in the new one meanwhile', async () => {
    const state = reactive({
      rows: [row('a'), row('b')],
      marked: [row('a'), row('b')],
      form: { status: 'draft', note: '', to: { city: 'Oslo', zip: '' } },
    })
    const old = [state.rows, at(state.marked, 0), state.form, state.form.to]
    const run = refused<string>((city) => {
      state.rows = state.rows.filter((r) => r.text !== 'a')
      state.marked = state.marked.map((r) => (r.text === 'a' ? { ...r, qty: 5 } : r))
      state.form = { ...state.form, status: 'sent', to: { ...state.form.to, city } }
    }).run('Rome')
    expect([texts(state.rows), texts(state.marked), state.form.to.city]).toEqual([
      'b1',
      'a5,b1',
      'Rome',
    ])
    state.rows.push(row('typed'))
    at(state.marked, 0).text = 'typed'
    state.form.note = 'typed'
    state.form.to.zip = '0150'
    await run
    expect([texts(state.rows), texts(state.marked)]).toEqual(['a1,b1,typed1', 'typed1,b1'])
    expect(toRaw(state.form)).toEqual({
      status: 'draft',
      note: 'typed',
      to: { city: 'Oslo', zip: '0150' },
    })
    const now = [state.rows, at(state.marked, 0), state.form, state.form.to]
    expect(now.every((o, i) => o === old[i])).toBe(true)
  })

  test('a new row that is refused goes, also when it was typed in, and changes no other', async () => {
    const state = reactive({
      rows: [row('a'), row('b')],
      less: [row('a'), row('b')],
      pinned: { ...row('a'), id: 1 },
    })
    const run = refused<string>((text) => {
      state.rows.unshift(row(text))
      state.rows.pop()
      state.less = [{ ...at(state.less, 1) }]
      state.pinned = { ...row(text), id: 2 }
    }).run('new')
    at(state.rows, 0).qty = 9
    at(state.less, 0).qty = 9
    state.pinned.qty = 9
    await run
    expect([texts(state.rows), at(state.less, 0).qty]).toEqual(['a1,b1', 1])
    expect(toRaw(state.pinned)).toEqual({ ...row('a'), id: 1 })
  })

  test('an object that holds itself, in the place of another one that does', async () => {
    interface Node {
      name: string
      self?: Node
    }
    const node = (name: string): Node => {
      const made: Node = { name }
      made.self = made
      return made
    }
    const state = reactive({ node: node('a') })
    const old = state.node
    const run = refused<string>((name) => {
      state.node = node(name)
    }).run('b')
    state.node.name = 'typed'
    await run
    expect([state.node === old, state.node.self === old, state.node.name]).toEqual([
      true,
      true,
      'typed',
    ])
  })

  test('an update that starts another one: each takes back its own', async () => {
    const state = reactive({ inner: 0, outer: 0 })
    const count = signal(0)
    const inner = refused<number>((by) => {
      state.inner += by
    })
    let started: Promise<unknown> = Promise.resolve()
    const run = refused<number>((by) => {
      count.value = by
      started = inner.run(by)
      state.outer += by
      count.value = by * 2
    }, 5).run(3)
    expect([state.inner, state.outer, count.value]).toEqual([3, 3, 6])
    await started
    expect([state.inner, state.outer, count.value]).toEqual([0, 3, 6])
    await run
    expect([state.inner, state.outer, count.value]).toEqual([0, 0, 0])
    // Nothing is kept of what changes from now on.
    expect(UNDO.update).toBe(undefined)
  })

  test('a row the server sent back in the meantime is there once', async () => {
    const state = reactive({ rows: [1, 2, 3].map((id) => ({ id, qty: 1 })) })
    const run = refused<number>((id) => {
      state.rows = state.rows.filter((r) => r.id !== id)
    }).run(2)
    expect(state.rows.map((r) => r.id)).toEqual([1, 3])
    set(state, { rows: [1, 2, 3].map((id) => ({ id, qty: 5 })) })
    await run
    expect(state.rows.map((r) => [r.id, r.qty])).toEqual([
      [1, 5],
      [2, 5],
      [3, 5],
    ])
  })

  test('of several, each takes back its own change, in either order', async () => {
    for (const [first, second] of [
      [10, 1],
      [1, 10],
    ]) {
      const store = useStore(defineStore(uid('todo'), () => ({ list: reactive(['a']) })))
      const add = (text: string): void => {
        store.list.push(text)
      }
      const kept = mutation(async (_: string) => undefined, { optimistic: add })
      const runs = [refused(add, first).run('x'), kept.run('k'), refused(add, second).run('y')]
      expect(store.$snapshot().list).toEqual(['a', 'x', 'k', 'y'])
      await Promise.all(runs)
      expect([...store.list]).toEqual(['a', 'k'])
      expect(store.$snapshot().list).toEqual(['a', 'k'])
    }
  })
})
