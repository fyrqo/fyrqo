/**
 * Computeds in the pages a server renders: worked out once, new after a write, never another visitor's, and nothing
 * of a page stays behind on what it shares with others.
 */
import { describe, expect, test } from 'bun:test'
import {
  computed,
  createRoot,
  currentScope,
  effect,
  onCleanup,
  type ReadonlySignal,
  runInScope,
  type Signal,
  signal,
  untrack,
} from '../../src/core/index.ts'
import { released } from './leak.ts'

/** Runs `fn` as the render of a page, for `visitor`. */
const page = <T>(fn: () => T, visitor = ''): T =>
  runInScope({ data: new Map([['visitor', visitor]]) }, fn)
const visitor = (): unknown => currentScope()?.data.get('visitor') ?? 'nobody'

/** How many computeds and effects hang on `source`: what a write to it has to tell. */
const told = (source: ReadonlySignal<unknown>): number => (source as Signal<unknown>).observers.size

describe('a computed made outside, read in a page', () => {
  test('runs once per page, however often it is read, also inside others', () => {
    const items = signal([1, 2, 3])
    let runs = 0
    const total = computed(() => {
      runs++
      return items.value.reduce((sum, n) => sum + n, 0)
    })
    const label = computed(() => `total ${total.value}`)
    page(() => {
      const twice = computed(() => total.value * 2)
      for (let i = 0; i < 100; i++) expect([total.value, twice.value]).toEqual([6, 12])
      expect([total.peek(), label.value]).toEqual([6, 'total 6'])
    })
    expect(runs).toBe(1)
  })

  test('is new after a write in the page, through every step of a chain', () => {
    const n = signal(1)
    const double = computed(() => n.value * 2)
    const label = computed(() => `${double.value}!`)
    page(() => {
      const local = computed(() => `${label.value} of ${n.value}`)
      expect([double.value, label.value, local.value]).toEqual([2, '2!', '2! of 1'])
      n.value = 5
      expect([double.value, label.value, local.value]).toEqual([10, '10!', '10! of 5'])
      n.value = 6
      expect(local.value).toBe('12! of 6')
    })
    expect(label.value).toBe('12!')
    n.value = 7
    expect(label.value).toBe('14!')
  })

  test('is new after a computed that it reads wrote a signal, whichever it reads first', () => {
    const degrees = signal(1)
    const label = signal('')
    const warm = computed(() => {
      label.value = `${degrees.value}°`
      return degrees.value > 50
    })
    const text = computed(() => `${label.value} ${warm.value}`)
    const loud = computed(() => `${label.value}!`)
    const both = computed(() => `${loud.value} ${warm.value}`)
    page(() => {
      text.value
      for (const next of [2, 3]) {
        degrees.value = next
        expect(text.value).toBe(`${next}° false`)
      }
    })
    page(() => {
      both.value
      for (const next of [4, 5]) {
        degrees.value = next
        expect(both.value).toBe(`${next}°! false`)
      }
    })
  })

  test('throws in the page that reads it, and works again after a write', () => {
    const text = signal('{')
    const parsed = computed(() => JSON.parse(text.value))
    page(() => {
      expect(() => parsed.value).toThrow()
      expect(() => parsed.value).toThrow()
      text.value = '[1]'
      expect(parsed.value).toEqual([1])
    })
    expect(parsed.value).toEqual([1])
  })

  test('counts on when its value depends on the one before', () => {
    const add = signal(1)
    // A default for the first run, and a value that may be undefined.
    const sum = computed<number>((before = 0) => before + add.value)
    const max = computed<number>((before) => Math.max(before ?? 0, add.value))
    const both = computed(() => [sum.value, max.value])
    expect(both.value).toEqual([1, 1])
    page(() => expect([sum.value, sum.value, max.value]).toEqual([1, 1, 1]))
    add.value = 5
    page(() => expect([sum.value, max.value, both.value]).toEqual([6, 5, [6, 5]]))
    add.value = 2
    page(() => expect([sum.value, max.value]).toEqual([8, 5]))
    expect(both.value).toEqual([8, 5])
  })

  test('has a value of its own per visitor when it asks for the request, also in pages that overlap', () => {
    const greeting = signal('Hello')
    let runs = 0
    const hello = computed(() => {
      runs++
      return `${greeting.value} ${visitor()}`
    })
    const loud = computed(() => `${hello.value}!`)
    const ann = { data: new Map([['visitor', 'Ann']]) }
    const bob = { data: new Map([['visitor', 'Bob']]) }
    const read = (): string[] => [hello.value, loud.value]
    expect(runInScope(ann, read)).toEqual(['Hello Ann', 'Hello Ann!'])
    expect(runInScope(bob, read)).toEqual(['Hello Bob', 'Hello Bob!'])
    expect(runInScope(ann, read)).toEqual(['Hello Ann', 'Hello Ann!'])
    expect(runs).toBe(2)
    runInScope(bob, () => {
      greeting.value = 'Bye'
      expect(read()).toEqual(['Bye Bob', 'Bye Bob!'])
    })
    expect(runInScope(ann, read)).toEqual(['Bye Ann', 'Bye Ann!'])
    expect(read()).toEqual(['Bye nobody', 'Bye nobody!'])
  })

  test('is one visitor’s from the moment it asks, also when its value stays the same', () => {
    const personal = signal(false)
    const name = computed(() => (personal.value ? visitor() : 'nobody'))
    // Its function takes the value before, so all pages share it, until something in it asks for the request.
    const title = computed((_before) => `for ${name.value}`)
    expect(page(() => title.value, 'Ann')).toBe('for nobody')
    personal.value = true
    expect([name.value, title.value]).toEqual(['nobody', 'for nobody'])
    expect(page(() => title.value, 'Ann')).toBe('for Ann')
    expect(page(() => title.value, 'Bob')).toBe('for Bob')
  })
})

describe('a computed made in a page', () => {
  test('and kept by something shared goes on for everybody', () => {
    const rate = signal(2)
    const prices = signal<ReadonlySignal<number>[]>([])
    const sum = computed(() => prices.value.reduce((all, price) => all + price.value, 0))
    page(() => {
      prices.value = [computed(() => 10 * rate.value)]
      expect(sum.value).toBe(20)
    })
    rate.value = 3
    expect(sum.value).toBe(30)
    page(() => {
      expect(sum.value).toBe(30)
      rate.value = 4
      expect(sum.value).toBe(40)
    })
    const seen: number[] = []
    const stop = effect(() => {
      seen.push(sum.value)
    })
    rate.value = 5
    page(() => {
      rate.value = 6
    })
    expect(seen).toEqual([40, 50, 60])
    stop()
  })

  test('keeps the value of one visitor from the others', () => {
    const kept: ReadonlySignal<string>[] = []
    page(() => {
      kept.push(computed(() => `for ${visitor()}`))
      expect(kept[0]?.value).toBe('for Ann')
    }, 'Ann')
    expect(page(() => kept[0]?.value, 'Bob')).toBe('for Bob')
    expect(kept[0]?.value).toBe('for nobody')
  })
})

test('request renders do not retain subscriptions on process-wide signals', () => {
  const source = signal(0)
  const shared = computed(() => source.value)
  for (let i = 0; i < 4; i++) {
    source.value = i
    runInScope({ data: new Map() }, () => {
      const c = computed(() => source.value)
      expect(c.value).toBe(i)
      expect(shared.value).toBe(i)
      effect(() => {
        throw Error('ran a browser effect on the server')
      })
    })
  }
  expect(source.observers.size).toBe(0)
})

describe('after a page', () => {
  /** A page's work on two shared signals: computeds in computeds, some outside and some its own. */
  const work = () => {
    const a = signal(1)
    const b = signal(1)
    const shared = computed(() => a.value + b.value)
    const personal = computed(() => `${visitor()} ${shared.value}`)
    return {
      a,
      b,
      shared,
      personal,
      read: () => {
        const own = computed(() => a.value * shared.value)
        const nested = computed(() => `${own.value} ${personal.value}`)
        return createRoot(() => [nested.value, untrack(() => own.value), shared.value])
      },
    }
  }

  test('nothing of it is left on what it read', () => {
    const { a, b, shared, personal, read } = work()
    for (let i = 0; i < 5; i++) page(read, `visitor ${i}`)
    page(() => {
      read()
      a.value = 2
      read()
    })
    expect([a, b, shared, personal].map(told)).toEqual([0, 0, 0, 0])
  })

  test('nor after an error in the middle of it', () => {
    const { a, b, shared, personal, read } = work()
    const failing = computed(() => {
      if (shared.value > 0) throw new Error('failed')
    })
    expect(() =>
      page(() => {
        read()
        computed(() => failing.value).value
      }),
    ).toThrow('failed')
    expect([a, b, shared, personal].map(told)).toEqual([0, 0, 0, 0])
  })

  test('its request can go, though it made and read what lives on', async () => {
    const { a, read } = work()
    const kept: ReadonlySignal<string>[] = []
    const gone = await released(() => {
      const scope = { data: new Map<unknown, unknown>([['visitor', 'Ann']]) }
      runInScope(scope, () => {
        read()
        kept.push(computed(() => `${a.value}`))
        kept[0]?.value
      })
      return scope
    })
    expect(gone).toBe(true)
    expect(kept[0]?.value).toBe('1')
  })

  test('an effect from outside goes on with the computeds the page read', () => {
    const { a, shared, read } = work()
    const seen: number[] = []
    let cleaned = 0
    const stop = effect(() => {
      seen.push(shared.value)
      onCleanup(() => cleaned++)
    })
    page(read)
    a.value = 2
    page(() => {
      read()
      a.value = 3
      read()
    })
    a.value = 4
    expect(seen).toEqual([2, 3, 4, 5])
    stop()
    expect(cleaned).toBe(4)
  })
})
