import { describe, expect, test } from 'bun:test'
import { createRoot, onCleanup, Show, signal } from '../../src/core/index.ts'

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
