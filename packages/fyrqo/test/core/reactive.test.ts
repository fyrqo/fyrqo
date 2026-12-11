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
  Show,
  signal,
  untrack,
  useContext,
} from '../../src/core/index.ts'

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
