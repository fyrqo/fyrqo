/**
 * What an effect or a computed writes itself does not run it again. It runs everything else that depends on the
 * signal, and the next change from elsewhere reaches the writer as before.
 */
import { describe, expect, test } from 'bun:test'
import { batch, computed, effect, onCleanup, signal } from '../../src/core/index.ts'

describe('an effect that writes what it reads', () => {
  test('runs once per change: a log and a counter get one entry each', () => {
    const path = signal('/')
    const log = signal<string[]>([])
    const changes = signal(0)
    effect(() => {
      log.value = [...log.value, path.value]
      changes.value++
    })
    path.value = '/a'
    path.value = '/b'
    expect(log.value).toEqual(['/', '/a', '/b'])
    expect(changes.value).toBe(3)
  })

  test('takes one item of a queue each time the queue is filled', () => {
    const queue = signal([1, 2, 3])
    const taken: number[] = []
    effect(() => {
      const [first, ...rest] = queue.value
      if (first === undefined) return
      taken.push(first)
      queue.value = rest
    })
    expect(taken).toEqual([1])
    queue.value = [...queue.peek(), 4]
    expect(taken).toEqual([1, 2])
    expect(queue.value).toEqual([3, 4])
  })

  test('runs the other effects and computeds that read it', () => {
    const add = signal(1)
    const total = signal(0)
    const label = computed(() => `total ${total.value}`)
    const labels: string[] = []
    const totals: number[] = []
    effect(() => {
      labels.push(label.value)
    })
    effect(() => {
      total.value += add.value
    })
    effect(() => {
      totals.push(total.value)
    })
    add.value = 5
    expect(totals).toEqual([1, 6])
    expect(labels).toEqual(['total 0', 'total 1', 'total 6'])
  })

  test('stays awake when it reads the signal through computeds only', () => {
    const text = signal('a')
    const upper = computed(() => text.value.toUpperCase())
    const title = computed(() => `<${upper.value}>`)
    const seen: string[] = []
    effect(() => {
      seen.push(title.value)
      if (title.value.length < 5) text.update((t) => `${t}.`)
    })
    for (const next of ['b', 'long', 'c']) text.value = next
    expect(seen).toEqual(['<A>', '<B>', '<LONG>', '<C>'])
    expect(title.value).toBe('<C.>')
  })

  test('stays awake when it throws after the write', () => {
    const n = signal(1)
    const odd = computed(() => n.value % 2 === 1)
    const seen: number[] = []
    effect(() => {
      seen.push(n.value)
      if (!odd.value) {
        n.value++
        throw new Error('even')
      }
    })
    expect(() => {
      n.value = 2
    }).toThrow('even')
    expect(n.value).toBe(3)
    n.value = 5
    expect(() => {
      n.value = 6
    }).toThrow('even')
    expect(seen).toEqual([1, 2, 5, 6])
  })

  test('its cleanup writes for it, too', () => {
    const id = signal(1)
    const closed = signal(0)
    const seen: string[] = []
    effect(() => {
      seen.push(`${id.value} after ${closed.value}`)
      onCleanup(() => closed.value++)
    })
    id.value = 2
    id.value = 3
    expect(seen).toEqual(['1 after 0', '2 after 1', '3 after 2'])
    // Written by another: that wakes it.
    closed.value = 10
    expect(seen.at(-1)).toBe('3 after 11')
  })

  test('a write of an effect inside it, or after an await, is not its own', async () => {
    const n = signal(9)
    const outer: number[] = []
    effect(() => {
      outer.push(n.value)
      effect(() => {
        if (n.value > 5) n.value = 5
      })
    })
    expect(outer).toEqual([9, 5])
    const step = signal(0)
    const steps: number[] = []
    effect(() => {
      const now = step.value
      steps.push(now)
      if (now < 2) Promise.resolve().then(() => step.update((s) => s + 1))
    })
    for (let i = 0; i < 4; i++) await null
    expect(steps).toEqual([0, 1, 2])
  })

  test('runs again when an effect inside it changed what it read, also after it failed', () => {
    const n = signal(1)
    const seen: number[] = []
    effect(() => {
      const now = n.value
      seen.push(now)
      effect(() => {
        if (n.value > 5) n.value = 5
      })
      if (now > 5) throw new Error('too much')
    })
    expect(() => {
      n.value = 9
    }).toThrow('too much')
    expect(seen).toEqual([1, 9, 5])
  })
})

describe('a computed that writes a signal', () => {
  /** Keeps `size` within `max`. */
  const fit = () => {
    const size = signal(4)
    const max = signal(5)
    const fitted = computed(() => {
      if (size.value > max.value) size.value = max.value
      return size.value
    })
    return { size, max, fitted }
  }

  test('that it reads settles, and tells the others', () => {
    const { size, max, fitted } = fit()
    const seen: number[] = []
    effect(() => {
      seen.push(size.value)
    })
    effect(() => {
      fitted.value
    })
    size.value = 20
    max.value = 3
    size.value = 2
    expect(fitted.value).toBe(2)
    expect(seen.at(-1)).toBe(2)
    expect(size.value).toBe(2)
  })

  test('wakes the effect whose own write made it run', () => {
    const { size, max, fitted } = fit()
    const seen: string[] = []
    effect(() => {
      seen.push(`${size.value} is ${fitted.value}`)
      if (size.value === 4) max.value = 2
    })
    expect(seen).toEqual(['4 is 4', '2 is 2'])
  })

  test('tells what read that signal before it, also when its own value stays the same', () => {
    const degrees = signal(1)
    const label = signal('')
    const warm = computed(() => {
      label.value = `${degrees.value}°`
      return degrees.value > 50
    })
    const text = computed(() => `${label.value} ${warm.value}`)
    const seen: string[] = []
    effect(() => {
      seen.push(`${label.value} ${warm.value}`)
    })
    for (const next of [2, 3]) {
      degrees.value = next
      expect([seen.at(-1), text.value]).toEqual([`${next}° false`, `${next}° false`])
    }
  })

  test('tells what read a computed over that signal before it, now and at each later change', () => {
    const page = signal(1)
    const filter = signal('')
    const offset = computed(() => page.value * 10)
    const shown = computed(() => {
      if (filter.value) page.value = 0
      return 'rows'
    })
    const text = computed(() => `${offset.value} ${shown.value}`)
    const seen: string[] = []
    effect(() => {
      seen.push(`${offset.value} ${shown.value}`)
    })
    let runs = 0
    effect(() => {
      shown.value
      runs++
    })
    expect(text.value).toBe('10 rows')
    filter.value = 'tea'
    expect([seen.at(-1), text.value]).toEqual(['0 rows', '0 rows'])
    page.value = 5
    expect([seen.at(-1), text.value]).toEqual(['50 rows', '50 rows'])
    // What reads only the computed that writes has nothing new.
    expect(runs).toBe(1)
  })

  test('takes turns with another one until they agree, and without an end stops with an error', () => {
    for (const end of [40, 1 / 0]) {
      const left = signal(0)
      const right = signal(0)
      let runs = 0
      const next = (n: number): number => {
        if (++runs > 5000) throw new Error('does not stop')
        return Math.min(n + 1, end)
      }
      const a = computed(() => {
        left.value = next(right.value)
        return 'a'
      })
      const b = computed(() => {
        right.value = next(left.value)
        return 'b'
      })
      // What reads them asks both once more after each of their writes: an effect, a computed, and what reads that.
      const both = computed(() => `${a.value} ${b.value}`)
      const chain = Array.from({ length: 20 }).reduce<typeof both>(
        (from) => computed(() => from.value),
        both,
      )
      const read = (): string => {
        for (const n of [1, 2, 3]) {
          left.value = n
          chain.value
        }
        return chain.value
      }
      const follow = (): string => {
        let text = ''
        effect(() => {
          text = `${a.value} ${b.value}`
        })
        return text
      }
      for (const way of [read, follow])
        if (end === 40) expect([way(), left.value, right.value]).toEqual(['a b', 40, 40])
        else expect(way).toThrow('Reactive cycle')
    }
  })
})

describe('effects that wake each other', () => {
  test('may take turns until they agree', () => {
    const low = signal(0)
    const high = signal(50)
    effect(() => {
      if (low.value < high.value) low.value++
    })
    effect(() => {
      if (high.value > low.value) high.value--
    })
    expect([low.value, high.value]).toEqual([25, 25])
  })

  test('without an end stop with an error that names them, and the rest goes on', () => {
    const ping = signal(0)
    const pong = signal(0)
    const other = signal('a')
    const seen: string[] = []
    effect(() => {
      if (pong.value) ping.value = pong.value + 1
    })
    effect(() => {
      if (ping.value) pong.value = ping.value + 1
    })
    effect(() => {
      seen.push(other.value)
    })
    let message = ''
    try {
      batch(() => {
        ping.value = 1
        other.value = 'b'
      })
    } catch (error) {
      message = String(error)
    }
    expect(message).toContain('Reactive cycle')
    expect(message).toContain('ping.value = pong.value + 1')
    expect(message).toContain('pong.value = ping.value + 1')
    expect(ping.value).toBeLessThan(1000)
    other.value = 'c'
    expect(seen).toEqual(['a', 'b', 'c'])
  })

  test('or an effect that computeds wake without an end', () => {
    const left = signal(0)
    const right = signal(0)
    const a = computed(() => {
      right.value = right.peek() + 1
      return left.value
    })
    const b = computed(() => {
      left.value = left.peek() + 1
      return right.value
    })
    let runs = 0
    expect(() =>
      effect(() => {
        if (++runs > 1000) throw new Error('does not stop')
        a.value + b.value
      }),
    ).toThrow('Reactive cycle')
  })
})
