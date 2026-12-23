import { describe, expect, test } from 'bun:test'
import {
  batch,
  computed,
  createContext,
  createRoot,
  effect,
  For,
  isSignal,
  mapArray,
  onCleanup,
  provide,
  runInScope,
  Show,
  signal,
  untrack,
  useContext,
} from '../../src/core/index.ts'
import { deep, shallow } from '../../src/store/equals.ts'

describe('signal', () => {
  test('reads, writes, peeks and updates', () => {
    const s = signal(1)
    expect(s.value).toBe(1)
    s.value = 2
    expect(s.peek()).toBe(2)
    s.update((v) => v + 1)
    expect(s.value).toBe(3)
    expect(JSON.stringify({ s })).toBe('{"s":3}')
    expect(isSignal(s)).toBe(true)
    expect(isSignal({ value: 1 })).toBe(false)
  })
})

describe('computed', () => {
  test('is lazy and cached', () => {
    const s = signal(1)
    let runs = 0
    const double = computed(() => {
      runs++
      return s.value * 2
    })
    expect(runs).toBe(0)
    expect(double.value).toBe(2)
    expect(double.value).toBe(2)
    expect(runs).toBe(1)
    s.value = 5
    expect(double.value).toBe(10)
    expect(runs).toBe(2)
    expect(double.peek()).toBe(10)
  })

  test('is glitch-free in a diamond', () => {
    const a = signal(1)
    const b = computed(() => a.value + 1)
    const c = computed(() => a.value * 10)
    const seen: string[] = []
    effect(() => {
      seen.push(`${b.value}-${c.value}`)
    })
    a.value = 2
    expect(seen).toEqual(['2-10', '3-20'])
  })

  test('stops propagation when the derived value is unchanged', () => {
    const a = signal(1)
    const parity = computed(() => a.value % 2)
    let runs = 0
    effect(() => {
      parity.value
      runs++
    })
    a.value = 3
    expect(runs).toBe(1)
    a.value = 4
    expect(runs).toBe(2)
  })
})

describe('effect', () => {
  test('re-runs on change and disposes', () => {
    const s = signal('a')
    const seen: string[] = []
    const dispose = effect(() => {
      seen.push(s.value)
    })
    s.value = 'b'
    dispose()
    s.value = 'c'
    expect(seen).toEqual(['a', 'b'])
  })

  test('tracks dynamic dependencies', () => {
    const flag = signal(true)
    const a = signal(1)
    const b = signal(2)
    let runs = 0
    effect(() => {
      runs++
      flag.value ? a.value : b.value
    })
    b.value = 3
    expect(runs).toBe(1)
    flag.value = false
    b.value = 4
    expect(runs).toBe(3)
    a.value = 9
    expect(runs).toBe(3)
  })

  test('runs cleanups before re-run and on dispose', () => {
    const s = signal(0)
    const log: string[] = []
    const dispose = effect(() => {
      const v = s.value
      onCleanup(() => log.push(`clean ${v}`))
    })
    s.value = 1
    dispose()
    expect(log).toEqual(['clean 0', 'clean 1'])
  })

  test('disposes nested effects when the parent re-runs', () => {
    const outer = signal(0)
    const inner = signal(0)
    let innerRuns = 0
    effect(() => {
      outer.value
      effect(() => {
        inner.value
        innerRuns++
      })
    })
    outer.value = 1
    innerRuns = 0
    inner.value = 1
    expect(innerRuns).toBe(1)
  })

  test('effects writing signals settle', () => {
    const a = signal(1)
    const b = signal(0)
    effect(() => {
      b.value = a.value * 2
    })
    const seen: number[] = []
    effect(() => {
      seen.push(b.value)
    })
    a.value = 2
    expect(seen).toEqual([2, 4])
  })
})

describe('batch and untrack', () => {
  test('batch defers effects to the end', () => {
    const a = signal(1)
    const b = signal(1)
    let runs = 0
    effect(() => {
      a.value + b.value
      runs++
    })
    const result = batch(() => {
      a.value = 2
      b.value = 2
      return 'done'
    })
    expect(result).toBe('done')
    expect(runs).toBe(2)
  })

  test('untrack does not subscribe', () => {
    const a = signal(1)
    let runs = 0
    effect(() => {
      untrack(() => a.value)
      runs++
    })
    a.value = 2
    expect(runs).toBe(1)
  })
})

describe('roots and context', () => {
  test('createRoot disposes everything inside', () => {
    const s = signal(0)
    let runs = 0
    createRoot((dispose) => {
      effect(() => {
        s.value
        runs++
      })
      dispose()
    })
    s.value = 1
    expect(runs).toBe(1)
  })

  test('context resolves through owners', () => {
    const Theme = createContext('light')
    expect(useContext(Theme)).toBe('light')
    const seen = provide(Theme, 'dark', () => {
      let inner = ''
      effect(() => {
        inner = useContext(Theme)
      })
      return inner
    })
    expect(seen).toBe('dark')
  })
})

describe('control flow', () => {
  test('mapArray keeps rows for retained items', () => {
    const a = { id: 'a' }
    const b = { id: 'b' }
    const c = { id: 'c' }
    const list = signal([a, b])
    let created = 0
    const disposed: string[] = []
    createRoot(() => {
      const rows = mapArray(
        () => list.value,
        (item) => {
          created++
          onCleanup(() => disposed.push(item.id))
          return item.id.toUpperCase()
        },
      )
      expect(rows()).toEqual(['A', 'B'])
      list.value = [b, c, a]
      expect(rows()).toEqual(['B', 'C', 'A'])
      expect(created).toBe(3)
      list.value = [c]
      expect(rows()).toEqual(['C'])
      expect(disposed.sort()).toEqual(['a', 'b'])
    })
  })

  test('For renders items and fallback', () => {
    const items = signal<string[]>([])
    const view = <() => unknown>(<unknown>For({
      get each() {
        return items.value
      },
      fallback: 'empty',
      children: (x: string, i: number) => `${i}:${x}`,
    }))
    expect(view()).toBe('empty')
    items.value = ['x', 'y']
    expect(view()).toEqual(['0:x', '1:y'])
  })

  test('Show switches between children and fallback', () => {
    const user = signal<{ name: string } | null>(null)
    const view = <() => unknown>(<unknown>Show({
      get when() {
        return user.value
      },
      fallback: 'guest',
      children: (u: { name: string }) => `hi ${u.name}`,
    }))
    expect(view()).toBe('guest')
    user.value = { name: 'ada' }
    expect(view()).toBe('hi ada')
    const plain = Show({ when: true, children: 'yes' }) as () => unknown
    expect(plain()).toBe('yes')
  })
})

test('an effect that throws without a boundary leaves the other effects running', () => {
  const a = signal(0)
  const b = signal(0)
  const seen: number[] = []
  let fails = 0
  effect(() => {
    if (a.value > 0) {
      fails++
      throw new Error('boom')
    }
  })
  effect(() => void seen.push(a.value + b.value * 10))
  // The error still reaches the writer, after the healthy effect ran.
  expect(() => {
    a.value = 1
  }).toThrow('boom')
  expect(seen).toEqual([0, 1])
  b.value = 1
  expect(seen).toEqual([0, 1, 11])
  // The failing effect runs again on the next change.
  expect(() => {
    a.value = 2
  }).toThrow('boom')
  expect(fails).toBe(2)
  expect(seen).toEqual([0, 1, 11, 12])
})

test('a computed that throws throws again on the next read', () => {
  const n = signal(1)
  const c = computed(() => {
    if (n.value > 1) throw new Error('too big')
    return n.value
  })
  expect(c.value).toBe(1)
  n.value = 2
  expect(() => c.value).toThrow('too big')
  expect(() => c.value).toThrow('too big')
})

describe('equals', () => {
  test('the default is Object.is: NaN stays equal, -0 and +0 differ', () => {
    const n = signal(Number.NaN)
    let runs = 0
    effect(() => {
      n.value
      runs++
    })
    n.value = Number.NaN
    expect(runs).toBe(1)
    const z = signal(0)
    let zr = 0
    effect(() => {
      z.value
      zr++
    })
    z.value = -0
    expect(zr).toBe(2)
  })

  test('false: every write tells, for a value changed in place', () => {
    const list = signal([1], { equals: false })
    const seen: number[] = []
    effect(() => {
      seen.push(list.value.length)
    })
    const same = list.value
    same.push(2)
    list.value = same
    expect(seen).toEqual([1, 2])
  })

  test('a comparison of its own, on signals and computeds; never called on the first value', () => {
    const calls: unknown[][] = []
    const byId = (a: { id: number }, b: { id: number }) => {
      calls.push([a, b])
      return a.id === b.id
    }
    const user = signal({ id: 1, name: 'a' }, { equals: byId })
    const seen: string[] = []
    effect(() => {
      seen.push(user.value.name)
    })
    user.value = { id: 1, name: 'b' }
    expect(seen).toEqual(['a'])
    user.value = { id: 2, name: 'c' }
    expect(seen).toEqual(['a', 'c'])

    const src = signal(1)
    const parity = computed(() => ({ odd: src.value % 2 === 1 }), {
      equals: (a, b) => a.odd === b.odd,
    })
    const odd: boolean[] = []
    effect(() => {
      odd.push(parity.value.odd)
    })
    src.value = 3
    src.value = 4
    expect(odd).toEqual([true, false])
  })

  test('shallow and deep from fyrqo/store', () => {
    expect(shallow({ a: 1, b: [1] }, { a: 1, b: [1] })).toBe(false)
    expect(shallow({ a: 1 }, { a: 1 })).toBe(true)
    expect(shallow([1, 2], [1, 2])).toBe(true)
    expect(shallow([1], { 0: 1 })).toBe(false)
    expect(deep({ a: 1, b: [1, { c: new Date(5) }] }, { a: 1, b: [1, { c: new Date(5) }] })).toBe(
      true,
    )
    expect(deep({ a: Number.NaN }, { a: Number.NaN })).toBe(true)
    expect(deep(new Map([[1, { x: 1 }]]), new Map([[1, { x: 1 }]]))).toBe(true)
    expect(deep(new Set([1, 2]), new Set([1, 3]))).toBe(false)
    expect(deep(new Set([1, 2]), new Set([2, 1]))).toBe(true)
    // Objects in a Set, or as keys of a Map, are compared by what they hold, in order.
    const at = (x: number, y = 0): { x: number; y: number } => ({ x, y })
    expect(deep(new Set([at(1), at(2)]), new Set([at(1), at(2)]))).toBe(true)
    expect(deep(new Set([at(1), at(2)]), new Set([at(1), at(3)]))).toBe(false)
    expect(deep(new Map([[at(1), 'a']]), new Map([[at(1), 'a']]))).toBe(true)
    expect(deep(new Map([[at(1), 'a']]), new Map([[at(1), 'b']]))).toBe(false)
    expect(deep(new Map([[at(1), 'a']]), new Map([[at(1, 1), 'a']]))).toBe(false)
    const a: Record<string, unknown> = { n: 1 }
    a.self = a
    const b: Record<string, unknown> = { n: 1 }
    b.self = b
    expect(deep(a, b)).toBe(true)
    const tags = signal(['x'], { equals: shallow })
    let runs = 0
    effect(() => {
      tags.value
      runs++
    })
    tags.value = ['x']
    expect(runs).toBe(1)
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

test('a computed recovers from transient failure, also through a catching parent', () => {
  const input = signal('1')
  const read = computed(() => JSON.parse(input.value))
  const safe = computed(() => {
    try {
      return read.value
    } catch {
      return 'fallback'
    }
  })
  const seen: unknown[] = []
  effect(() => {
    seen.push(safe.value)
  })
  input.value = '-'
  input.value = '1'
  input.value = '2'
  expect(seen).toEqual([1, 'fallback', 1, 2])
})
test('an effect that normalizes a computed source stays live', () => {
  const text = signal(' a')
  const trimmed = computed(() => text.value.trim())
  effect(() => {
    text.value = trimmed.value
  })
  for (const word of ['b', 'c', 'd']) {
    text.value = ' ' + word
    expect(text.value).toBe(word)
  }
})
test('reactive cycles fail without monopolizing a flush', () => {
  const read = (): number => v.value
  const v = computed(read)
  expect(read).toThrow('Reactive cycle')
  const n = signal(1)
  expect(() =>
    effect(() => {
      n.value++
    }),
  ).toThrow('Reactive cycle')
})
