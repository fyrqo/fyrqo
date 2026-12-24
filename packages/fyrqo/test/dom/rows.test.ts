import { afterEach, describe, expect, test } from 'bun:test'
import { type Signal, signal } from '#core'
import { hydrate, render } from '../../src/dom/index.ts'
import { type Component, identical, islands, mismatches } from './islands.ts'

/* A list that changes its order: the fewest rows move, and one that moves keeps its state where the browser can. */

const { load, serve } = islands('rows')
afterEach(() => document.body.replaceChildren())

const SOURCE = `import { For, signal } from 'fyrqo'
export function List(p) {
  'use island'
  return <ul><li>first</li><For each={p.rows.value}>{(row) => row % 3 ? <li>{row}</li> : <><li>{row}</li><hr /></>}</For><li>last</li></ul>
}
export const all = { List }`

type Rows = Signal<number[]>

async function drawn(rows: Rows): Promise<HTMLElement> {
  const { all } = (await load(SOURCE, 'dom')) as unknown as { all: { List: Component } }
  const root = document.createElement('main')
  document.body.append(root)
  render(() => all.List({ rows }), root)
  return root.querySelector('ul') as HTMLElement
}

const texts = (ul: Element): string =>
  [...ul.children].map((el) => (el.localName === 'hr' ? '-' : el.textContent)).join(' ')
const wanted = (rows: number[]): string =>
  ['first', ...rows.map((row) => (row % 3 ? row : `${row} -`)), 'last'].join(' ')

/** How the nodes got to their places while `change` ran: put in, or moved. */
function steps(ul: Element, change: () => void): { put: number; moved: number } {
  const seen = { put: 0, moved: 0 }
  const own = Object.getOwnPropertyDescriptor(ul, 'insertBefore')
  ul.insertBefore = <T extends Node>(node: T, at: Node | null): T => {
    seen[node.parentNode === ul ? 'moved' : 'put']++
    return Element.prototype.insertBefore.call<Element, [T, Node | null], T>(ul, node, at)
  }
  change()
  if (own) Object.defineProperty(ul, 'insertBefore', own)
  else Reflect.deleteProperty(ul, 'insertBefore')
  return seen
}

/** The length of the longest run of `now` that stands in the order of `before`. */
function longest(before: number[], now: number[]): number {
  const best: number[] = []
  const places = now.map((row) => before.indexOf(row)).filter((at) => at >= 0)
  for (const [i, at] of places.entries())
    best[i] = 1 + Math.max(0, ...places.slice(0, i).map((x, k) => (x < at ? (best[k] ?? 0) : 0)))
  return Math.max(0, ...best)
}

describe('a list that changes its order', () => {
  // The rows 3 and 6 have a second node, which goes with them.
  test.each([
    ['the last one first', [6, 1, 2, 3, 4, 5], 2],
    ['the first one last', [2, 3, 4, 5, 6, 1], 1],
    ['two change places', [5, 2, 3, 4, 1, 6], 2],
    ['the next one down', [2, 1, 3, 4, 5, 6], 1],
    ['turned round', [6, 5, 4, 3, 2, 1], 6],
    ['one leaves', [1, 2, 4, 5, 6], 0],
    ['one leaves and one goes up', [1, 5, 2, 4, 6], 1],
  ])('moves no more rows than it has to: %s', async (_, next, most) => {
    const rows: Rows = signal([1, 2, 3, 4, 5, 6])
    const ul = await drawn(rows)
    const { put, moved } = steps(ul, () => {
      rows.value = next
    })
    expect([texts(ul), put, moved]).toEqual([wanted(next), 0, most])
  })

  test('any order after any other: the rows stay the same elements, and the rest stands', async () => {
    let seed = 7
    const random = (below: number): number => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31
      return Math.floor((seed / 2 ** 31) * below)
    }
    // Rows with one node each, whose moves can be counted.
    const pick = (): number[] => {
      const from = Array.from({ length: 12 }, (_, i) => 3 * i + 1)
      return Array.from({ length: random(12) }, () => from.splice(random(from.length), 1)).flat()
    }
    const rows: Rows = signal(pick())
    const ul = await drawn(rows)
    for (let round = 0; round < 300; round++) {
      const before = rows.value
      const now = pick()
      const kept = now.filter((row) => before.includes(row)).length
      const elements = new Map([...ul.children].map((el) => [el.textContent, el]))
      const { put, moved } = steps(ul, () => {
        rows.value = now
      })
      expect(texts(ul)).toBe(wanted(now))
      expect([round, put, moved]).toEqual([round, now.length - kept, kept - longest(before, now)])
      expect([...ul.children].filter((el) => elements.get(el.textContent) === el)).toHaveLength(
        kept + 2,
      )
    }
  })

  test('a row that moves is moved in one step where the browser can, and a new one is put in', async () => {
    const rows: Rows = signal([1, 2, 4])
    const ul = await drawn(rows)
    const moved: (string | null)[] = []
    Reflect.set(ul, 'moveBefore', (node: Node, at: Node | null) => {
      moved.push(node.textContent)
      Element.prototype.insertBefore.call(ul, node, at)
    })
    const { put } = steps(ul, () => {
      rows.value = [4, 1, 5, 2]
    })
    expect([texts(ul), moved, put]).toEqual([wanted([4, 1, 5, 2]), ['4'], 1])
  })

  test('the field that the visitor is in keeps the focus, also where the browser puts a row in again', async () => {
    const source = `import { For } from 'fyrqo'
    export const all = { Fields: (p) => <ul><For each={p.rows.value}>{(row) => <li><input id={'f' + row} /></li>}</For></ul> }`
    const { all } = (await load(source, 'dom')) as unknown as { all: { Fields: Component } }
    const rows: Rows = signal([1, 2, 3, 4])
    render(() => all.Fields({ rows }), document.body)
    const focused = (): string | undefined => document.activeElement?.id
    const field = document.querySelector<HTMLElement>('#f3')
    field?.focus()
    for (const next of [
      [1, 3, 2, 4],
      [3, 1, 2, 4],
      [4, 2, 1, 3],
      [3, 4, 2, 1],
    ]) {
      rows.value = next
      expect(focused()).toBe('f3')
    }
    // Its row goes: nobody has the focus then, and it does not come back with the row.
    rows.value = [1, 2]
    const { focus } = HTMLElement.prototype
    let calls = 0
    HTMLElement.prototype.focus = () => {
      calls++
    }
    rows.value = [3, 2, 1]
    rows.value = [1, 2, 3]
    HTMLElement.prototype.focus = focus
    // (To focus the page would make the browser lay it out for each row that moves.)
    expect([focused() === 'f3', calls]).toEqual([false, 0])
  })

  test('the rows of the server are taken, and move like others', async () => {
    const rows: Rows = signal([1, 2, 3, 4])
    const { el, Comp } = await serve(SOURCE, 'List', { rows })
    const problems = mismatches(el)
    const before = [...el.querySelectorAll('li')]
    hydrate(() => Comp({ rows }), el)
    const ul = el.querySelector('ul') as HTMLElement
    expect(identical([...ul.querySelectorAll('li')], before)).toBe(true)
    const { put, moved } = steps(ul, () => {
      rows.value = [4, 1, 2, 3]
    })
    expect([texts(ul), put, moved, problems]).toEqual([wanted([4, 1, 2, 3]), 0, 1, []])
  })
})

test('options go in from the first to the last, so the first one is chosen, as in a page', async () => {
  const source = `import { For } from 'fyrqo'
  export const all = { Free: (p) => <select><For each={p.list.value}>{(o) => <option>{o}</option>}</For></select> }`
  const { all } = (await load(source, 'dom')) as unknown as { all: { Free: Component } }
  const list = signal<string[]>([])
  render(() => all.Free({ list }), document.body)
  const select = document.body.querySelector('select') as HTMLSelectElement
  const put: (string | null)[] = []
  // Browsers choose the first option as soon as there is one, and it stays chosen.
  const insert = select.insertBefore.bind(select)
  select.insertBefore = <T extends Node>(node: T, at: Node | null): T => {
    if (node.nodeName === 'OPTION') put.push(node.textContent)
    return insert(node, at)
  }
  list.value = ['x', 'y', 'z']
  expect([put, select.value]).toEqual([['x', 'y', 'z'], 'x'])
})
