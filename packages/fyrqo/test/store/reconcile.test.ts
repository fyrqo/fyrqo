import { describe, expect, test } from 'bun:test'
import { effect, signal } from '../../src/core/index.ts'
import { reconcile } from '../../src/store/index.ts'

describe('reconcile', () => {
  test('equal data gives back the very same reference', () => {
    const old = { user: { id: 1, name: 'Ada' }, tags: ['a', 'b'], at: new Date(0) }
    const next = JSON.parse(JSON.stringify(old))
    next.at = new Date(0)
    expect(reconcile(old, next)).toBe(old)
  })

  test('one changed item: a new array where only that item is new', () => {
    const old = [
      { id: 1, n: 'a' },
      { id: 2, n: 'b' },
      { id: 3, n: 'c' },
    ]
    const out = reconcile(old, [
      { id: 1, n: 'a' },
      { id: 2, n: 'B' },
      { id: 3, n: 'c' },
    ])
    expect(out).not.toBe(old)
    expect(out[0]).toBe(old[0])
    expect(out[1]).toEqual({ id: 2, n: 'B' })
    expect(out[1]).not.toBe(old[1])
    expect(out[2]).toBe(old[2])
  })

  test('reordered items keep their objects (matched by id)', () => {
    const a = { id: 'a', v: 1 }
    const b = { id: 'b', v: 2 }
    const out = reconcile(
      [a, b],
      [
        { id: 'b', v: 2 },
        { id: 'a', v: 1 },
      ],
    )
    expect(out[0]).toBe(b)
    expect(out[1]).toBe(a)
  })

  test('key picks the field; items without one are matched by position', () => {
    const old = [{ slug: 'x', v: 1 }, { v: 2 }]
    expect(reconcile(old, [{ slug: 'x', v: 1 }, { v: 2 }], { key: 'slug' })).toBe(old)
    const plain = [{ v: 1 }, { v: 2 }]
    const out = reconcile(plain, [{ v: 1 }, { v: 3 }])
    expect(out[0]).toBe(plain[0])
    expect(out[1]).toEqual({ v: 3 })
  })

  test('duplicate keys fall back to position', () => {
    const old = [
      { id: 1, v: 'a' },
      { id: 1, v: 'b' },
    ]
    const out = reconcile(old, [
      { id: 1, v: 'a' },
      { id: 1, v: 'c' },
    ])
    expect(out[0]).toBe(old[0])
    expect(out[1]).toEqual({ id: 1, v: 'c' })
  })

  test('removed and added items, and removed keys', () => {
    const a = { id: 1 }
    const out = reconcile([a, { id: 2 }], [a, { id: 3 }])
    expect(out[0]).toBe(a)
    expect(out).toHaveLength(2)
    expect(reconcile([a, { id: 2 }], [{ id: 1 }])).toEqual([a])
    const o = { x: 1, y: 2 }
    expect(reconcile(o, { x: 1 })).toEqual({ x: 1 })
    expect(reconcile(o, { x: 1 })).not.toBe(o)
  })

  test('NaN equals NaN; -0 is not +0; class instances are taken as they come', () => {
    const o = { n: Number.NaN }
    expect(reconcile(o, { n: Number.NaN })).toBe(o)
    expect(Object.is(reconcile({ z: 0 }, { z: -0 }).z, -0)).toBe(true)
    class P {
      x = 1
    }
    const p = new P()
    const q = new P()
    expect(reconcile(p, q)).toBe(q)
  })

  test('a signal written with reconciled equal data does not update', () => {
    const data = signal([{ id: 1, n: 'a' }])
    let runs = 0
    effect(() => {
      data.value
      runs++
    })
    data.value = reconcile(data.peek(), [{ id: 1, n: 'a' }])
    expect(runs).toBe(1)
    data.value = reconcile(data.peek(), [{ id: 1, n: 'b' }])
    expect(runs).toBe(2)
  })
})
