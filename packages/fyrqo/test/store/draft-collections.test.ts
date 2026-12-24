import { describe, expect, test } from 'bun:test'
import { signal } from '#core'
import { draft } from '../../src/store/index.ts'

/* Maps, sets and dates in a draft: what a recipe makes of them is what the same lines make of plain JavaScript. */

interface Row {
  id: number
  tags: string[]
  at?: Date
}
type People = Map<string, { n: number }>
interface State {
  list: Row[]
  people: People
  picked: Set<Row>
  tables: People[]
  other?: People
  groups?: Map<unknown, Row[]>
  notes: Map<Row, string>
  since: Date
}
const start = (): State => {
  const list = [1, 2, 3].map((id) => ({ id, tags: [`t${id}`] }))
  return {
    list,
    people: new Map([
      ['ann', { n: 1 }],
      ['bob', { n: 2 }],
    ]),
    picked: new Set(list.slice(2)),
    tables: [1, 2, 3].map((n) => new Map([[`p${n}`, { n }]])),
    notes: new Map(),
    since: new Date(0),
  }
}
/** The first item, which is there. */
function first<T>(list: Iterable<T>): T {
  for (const item of list) return item
  throw new Error('empty')
}

const recipes: Record<string, (d: State) => void> = {
  'a map without some entries': (d) => {
    d.people = new Map([...d.people].filter(([name]) => name !== 'ann'))
  },
  'the rows of a list by id, and in groups': (d) => {
    d.notes = new Map(d.list.map((r) => [r, `row ${r.id}`]))
    const groups = new Map<unknown, Row[]>()
    for (const row of d.list) groups.set(row.id % 2, [...(groups.get(row.id % 2) ?? []), row])
    d.groups = groups
  },
  'a set of rows': (d) => {
    d.picked = new Set(d.list)
  },
  'rows put into a set and a map that are there': (d) => {
    d.picked.add(first(d.list))
    d.notes.set(first(d.list), 'first')
    first(d.list).tags.push('picked')
  },
  'maps moved in their list': (d) => {
    d.tables.shift()
    d.tables.reverse()
  },
  'maps read and changed, then moved in their list': (d) => {
    for (const table of d.tables) for (const person of table.values()) person.n *= 2
    d.tables.splice(0, 1)
    first(d.tables).set('new', { n: 9 })
  },
  'a map moved to another field': (d) => {
    d.other = d.people
    d.people = first(d.tables)
    d.other.delete('ann')
  },
  'a map in two fields, changed later': (d) => {
    const { people } = d
    d.other = people
    people.set('cid', { n: 3 })
  },
  'a map in a map in what was written': (d) => {
    const rows = new Map([['all', d.list]])
    Object.assign(d, { list: [{ id: 9, tags: [], index: new Map([['rows', rows]]) }] })
  },
  'a date moved to a row': (d) => {
    d.since.setTime(5)
    first(d.list).at = d.since
  },
}

/** Everything in a value, read part by part. */
const text = (value: unknown): string => Bun.inspect(value, { depth: 9 })

describe('a recipe with maps, sets and dates gives what plain JavaScript does', () => {
  for (const [name, recipe] of Object.entries(recipes))
    test(name, () => {
      const plain = start()
      recipe(plain)
      const before = start()
      const state = signal(before)
      state.update(
        draft((d) => {
          recipe(d)
        }),
      )
      expect(text(state.value)).toBe(text(plain))
      expect(text(before)).toBe(text(start()))
      // No draft of a map is left, and the next update works.
      expect(state.value.people.constructor).toBe(Map)
      state.update(
        draft((d) => {
          d.people.clear()
        }),
      )
      expect(state.value.people.size).toBe(0)
    })

  test('a row is the same object in its list, in a set and as a key', () => {
    const state = signal(start())
    state.update(
      draft((d) => {
        d.picked = new Set(d.list)
        d.notes = new Map(d.list.map((r) => [r, 'note']))
        // Only something in the row changes.
        first(d.list).tags.push('new')
      }),
    )
    const { list, picked, notes } = state.value
    expect(list.map((r) => [picked.has(r), notes.has(r)])).toEqual(list.map(() => [true, true]))
    expect(first(list).tags).toEqual(['t1', 'new'])
  })

  test('what is put back as it was changes nothing', () => {
    const state = signal(start())
    const { value } = state
    const third = value.list[2]
    state.update(
      draft((d) => {
        for (const row of d.list) if (row.id === 3) d.picked.add(row)
        d.people.set('ann', first(d.people.values()))
      }),
    )
    expect(state.value).toBe(value)
    expect(third && state.value.picked.has(third)).toBe(true)
  })
})

test('a new value made of the draft has its parts, not drafts of them', () => {
  const list = signal(start().list)
  const [, second] = list.value
  list.update(draft((d) => d.filter((r) => r.id !== 1)))
  expect(list.value.map((r) => [r.id, r.tags.join()])).toEqual([
    [2, 't2'],
    [3, 't3'],
  ])
  expect(list.value[0]).toBe(second)
  const people = signal(start().people)
  people.update(draft((d) => new Map([...d].filter(([, { n }]) => n > 1))))
  expect(text(people.value)).toBe(text(new Map([['bob', { n: 2 }]])))
})

test('what is written into a draft may hold itself', () => {
  interface Node {
    name: string
    peers: Set<Node>
  }
  const [a, b]: Node[] = ['a', 'b'].map((name) => ({ name, peers: new Set() }))
  if (!a || !b) throw new Error('two nodes')
  a.peers.add(b)
  b.peers.add(a)
  const graph = signal({ nodes: new Map<string, Node>(), size: 0 })
  graph.update(
    draft((d) => {
      d.nodes = new Map([a, b].map((node) => [node.name, node]))
      d.size = 2
    }),
  )
  expect(graph.value.nodes.get('a')?.peers.has(b)).toBe(true)
})
