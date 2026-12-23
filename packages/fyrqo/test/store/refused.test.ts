import '../dom/setup.ts'

import { describe, expect, test } from 'bun:test'
import { createRoot, effect, signal } from '#core'
import { linked, mutation, reactive, resource, set } from '../../src/store/index.ts'
import { uid } from './rows.ts'

/* A write that the server refuses, while the visitor or the server has changed the same state since. */

interface Item {
  id: number
  text: string
  done?: boolean
}
const item = (id: number, text: string): Item => ({ id, text })
const shown = (list: readonly Item[]): string =>
  list.map((x) => (x.done ? `${x.text}!` : x.text)).join()

/** A write that waits until the test answers it. */
function write<I>(
  optimistic: (input: I) => void,
  invalidate?: readonly string[][] | ((result: undefined, input: I) => readonly string[][]),
) {
  const answers: { taken: () => void; refused: () => void }[] = []
  const save = mutation(
    (_: I) =>
      new Promise<undefined>((resolve, reject) =>
        answers.push({
          taken: () => resolve(undefined),
          refused: () => reject(new Error('refused')),
        }),
      ),
    { optimistic, ...(invalidate && { invalidate }) },
  )
  return {
    ...save,
    /** Runs one write, and gives how to answer it. */
    send(input: I) {
      const run = save.run(input)
      const answer = answers.at(-1)
      const settle = (how: 'taken' | 'refused') => async () => {
        answer?.[how]()
        return run
      }
      return { taken: settle('taken'), refused: settle('refused') }
    },
  }
}

test('what the visitor typed into a row of a later write stays when an earlier one is refused', async () => {
  const state = reactive({ rows: [item(1, 'one')] })
  const add = write((x: Item) => {
    state.rows.push(x)
  })
  const first = add.send(item(2, 'A'))
  const second = add.send(item(3, 'B'))
  const row = state.rows.at(-1)
  if (row) row.text = 'typed'
  await second.taken()
  await first.refused()
  expect(shown(state.rows)).toBe('one,typed')
  expect(state.rows[1] === row).toBe(true)
})

describe('a write that worked is not applied again over the server’s answer', () => {
  test('in a signal', async () => {
    const list = signal([item(1, 'one')])
    const add = write((x: Item) => list.update((l) => [...l, x]))
    const first = add.send(item(2, 'A'))
    await add.send(item(3, 'B')).taken()
    list.value = [item(1, 'one'), item(3, 'B')]
    await first.refused()
    expect(shown(list.value)).toBe('one,B')
  })

  test('in `reactive` state', async () => {
    const state = reactive({ rows: [item(1, 'one')], count: 1 })
    const add = write((x: Omit<Item, 'id'>) => {
      state.rows.push({ id: 0, ...x })
      state.count++
    })
    const first = add.send({ text: 'A' })
    await add.send({ text: 'B' }).taken()
    set(state, { rows: [item(1, 'one'), item(3, 'B')], count: 2 })
    await first.refused()
    expect([shown(state.rows), state.count]).toEqual(['one,B', 2])
  })

  test('in a number, where the answer looks like the refused change', async () => {
    const stock = signal(5)
    const buy = write((n: number) => stock.update((s) => s - n))
    const first = buy.send(1)
    await buy.send(1).taken()
    stock.value = 4
    await first.refused()
    expect(stock.value).toBe(4)
  })
})

describe('where something else changed the same thing', () => {
  /** A list from the server that the page shows and edits, and how often it was fetched. */
  async function served(rows: () => Item[]) {
    const key = uid('list')
    let fetched = 0
    const list = createRoot(() => {
      const data = resource(
        async () => {
          fetched++
          return rows()
        },
        { key: [key], initial: rows(), staleTime: 60_000 },
      )
      return linked(
        () => data.data.value,
        (now) => now ?? [],
      )
    })
    return { key, list, fetched: () => fetched }
  }

  test('the keys of the mutation are fetched again, and an equal answer counts too', async () => {
    const { key, list, fetched } = await served(() => [item(1, 'one'), item(2, 'two')])
    const edit = write(
      (x: Item) => list.update((l) => l.map((y) => (y.id === x.id ? { ...y, ...x } : y))),
      [[key]],
    )
    const sent = edit.send(item(2, 'NOT SAVED'))
    // Another row of the same list.
    list.update((l) => l.map((x) => (x.id === 1 ? { ...x, done: true } : x)))
    expect([shown(list.value), fetched()]).toEqual(['one!,NOT SAVED', 0])
    await sent.refused()
    expect([shown(list.value), fetched()]).toEqual(['one,two', 1])
  })

  test('so is a list whose refused order got another row', async () => {
    const { key, list, fetched } = await served(() => [item(1, 'one'), item(2, 'two')])
    const turn = write(() => list.update((l) => [...l].reverse()), [[key]])
    const sent = turn.send(undefined)
    list.update((l) => [...l, item(3, 'three')])
    await sent.refused()
    expect([shown(list.value), fetched()]).toEqual(['one,two', 1])
  })

  test('nothing is fetched where the change could be taken back', async () => {
    const { key, list, fetched } = await served(() => [item(1, 'one')])
    const add = write((x: Item) => list.update((l) => [...l, x]), [[key]])
    const [first, second] = [add.send(item(2, 'NOT SAVED')), add.send(item(3, 'three'))]
    await first.refused()
    expect(shown(list.value)).toBe('one,three')
    await second.refused()
    expect(shown(list.value)).toBe('one')
    // In `reactive` state also when it has changed since: that is by row and by field.
    const state = reactive({ rows: [item(1, 'one')] })
    const push = write(
      (x: Item) => {
        state.rows.push(x)
      },
      [[key]],
    )
    const pushed = push.send(item(2, 'NOT SAVED'))
    state.rows.unshift(item(4, 'four'))
    await pushed.refused()
    expect([shown(state.rows), fetched()]).toEqual(['four,one', 0])
  })

  test('keys that need the result are not asked for without one', async () => {
    const count = signal(1)
    const asked: unknown[] = []
    const add = write(
      (n: number) => count.update((c) => c + n),
      (...args) => {
        asked.push(args)
        return []
      },
    )
    const sent = add.send(1)
    count.value = 9
    await sent.refused()
    expect([count.value, asked]).toEqual([9, []])
    await add.send(1).taken()
    expect(asked).toEqual([[undefined, 1]])
  })
})

describe('an error in the app’s own functions', () => {
  test('in `optimistic`: it is the error of the write, and nothing is left behind', async () => {
    const list = signal(['a'])
    const save = mutation(async (_: string) => 'saved', {
      optimistic: (x) => {
        list.update((l) => [...l, x])
        throw new Error('a mistake')
      },
    })
    expect(await save.run('b')).toBe(undefined)
    expect([list.value, save.pending.value, String(save.error.value)]).toEqual([
      ['a'],
      false,
      'Error: a mistake',
    ])
  })

  test('in what reads the result: what was saved stays', async () => {
    const list = signal(['a'])
    const save = mutation(async (_: string) => 'saved', {
      optimistic: (x) => list.update((l) => [...l, x]),
    })
    const stop = createRoot((dispose) => {
      effect(() => {
        if (save.data.value) throw new Error('a mistake')
      })
      return dispose
    })
    await save.run('b')
    stop()
    expect([list.value, String(save.error.value)]).toEqual([['a', 'b'], 'Error: a mistake'])
  })

  test('in `invalidate`: what was saved stays, also while an earlier write runs', async () => {
    const list = signal(['a'])
    const add = write((x: string) => list.update((l) => [...l, x]))
    const slow = add.send('slow')
    const save = mutation(async (_: string) => 'saved', {
      optimistic: (x) => list.update((l) => [...l, x]),
      invalidate: () => {
        throw new Error('a mistake')
      },
    })
    await save.run('b')
    expect([list.value, String(save.error.value)]).toEqual([['a', 'slow', 'b'], 'Error: a mistake'])
    await slow.refused()
    expect(list.value).toEqual(['a', 'b'])
  })
})
