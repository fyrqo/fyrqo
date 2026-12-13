import { describe, expect, test } from 'bun:test'
import { deserialize, parse, SerialError, serialize, stringify } from '../../src/config/serial.ts'
import fixtures from '../spec/fixtures/serial.json'

/** The values the fixtures name (`build`), made here as the Rust tests make theirs. */
const BUILT: Record<string, () => unknown> = {
  'undefined alone': () => undefined,
  '-0 alone': () => -0,
  'values JSON has no node for': () => [undefined, Number.NaN, Infinity, -Infinity, -0],
  'one array in two places': () => {
    const shared = ['a']
    return { x: shared, y: shared }
  },
  'dates, valid and not': () => [new Date(0), new Date(Number.NaN)],
  'a map, keys before values': () =>
    new Map<unknown, unknown>([
      ['k', { n: 1 }],
      [2, 'v'],
    ]),
  'a set': () => new Set([1, 'a']),
  'a bigint, a URL and a regular expression': () => [
    10n ** 20n,
    new URL('https://example.com/a?b=1'),
    /x\/y/gi,
  ],
  // biome-ignore lint/suspicious/noSparseArray: the hole is the case
  'an array with a hole': () => [1, , 3],
  'an object inside itself': () => {
    const o: Record<string, unknown> = { name: 'loop' }
    o.self = o
    return o
  },
}

describe('serial: the fixtures both runtimes write', () => {
  for (const c of fixtures.cases) {
    test(c.name, () => {
      const make = 'json' in c ? () => c.json : BUILT[c.name]
      if (!make) throw new Error(`no value for ${c.name}`)
      expect(stringify(make())).toBe(c.encoded)
      // Read back, it is the same value, and writes the same bytes again.
      const back = parse(c.encoded)
      expect(stringify(back)).toBe(c.encoded)
      // A cycle can't be compared by toEqual, nor an invalid date: both are checked below.
      if (c.name !== 'an object inside itself' && c.name !== 'dates, valid and not')
        expect(back).toEqual(make())
    })
  }
  test('every built case has its value here', () => {
    const named = fixtures.cases.filter((c) => 'build' in c).map((c) => c.name)
    expect(named.sort()).toEqual(Object.keys(BUILT).sort())
  })
})

describe('serial', () => {
  test('references stay shared, and a cycle comes back as a cycle', () => {
    const shared = { n: 1 }
    const back = deserialize(serialize({ a: shared, b: shared, list: [shared] }))
    expect(back).toEqual({ a: { n: 1 }, b: { n: 1 }, list: [{ n: 1 }] })
    if (!back || typeof back !== 'object') throw new Error('not an object')
    expect(Reflect.get(back, 'a')).toBe(Reflect.get(back, 'b'))
    const loop = parse('[{"self":0}]')
    expect(loop && typeof loop === 'object' && Reflect.get(loop, 'self')).toBe(loop)
  })

  test('an invalid date comes back invalid', () => {
    const back = parse(stringify([new Date(0), new Date(Number.NaN)]))
    if (!Array.isArray(back)) throw new Error('not an array')
    expect(back[0]).toEqual(new Date(0))
    expect(back[1] instanceof Date && Number.isNaN(back[1].getTime())).toBe(true)
  })

  test('-0, NaN and holes survive', () => {
    // biome-ignore lint/suspicious/noSparseArray: the hole is the case
    const back = deserialize(serialize({ z: -0, n: Number.NaN, h: [1, , 3] }))
    expect(Object.is(Reflect.get(Object(back), 'z'), -0)).toBe(true)
    expect(Reflect.get(Object(back), 'n')).toBeNaN()
    expect(1 in Object(Reflect.get(Object(back), 'h'))).toBe(false)
  })

  test("what can't be serialized is an error that says where", () => {
    expect(() => serialize({ cart: { items: [{ onClick: () => {} }] } })).toThrow(
      "a function can't be serialized at .cart.items[0].onClick",
    )
    class Point {
      x = 1
    }
    expect(() => serialize({ p: new Point() })).toThrow(
      "a Point (without toJSON) can't be serialized at .p",
    )
    expect(() => serialize(Symbol('s'))).toThrow(SerialError)
    // A class with toJSON is written as what toJSON gives.
    class Money {
      toJSON() {
        return '1.00'
      }
    }
    expect(stringify({ m: new Money() })).toBe('[{"m":1},"1.00"]')
  })

  test('bad input is an error, and a __proto__ key is a field', () => {
    for (const bad of ['{}', '[]', '[[5]]', '[["Nope"]]', '-9', '[[1.5]]'])
      expect(() => parse(bad), bad).toThrow(SerialError)
    const back = parse('[{"__proto__":1},{"polluted":2},2]')
    expect(Object.getPrototypeOf(back)).toBe(Object.prototype)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect(Object.keys(Object(back))).toEqual(['__proto__'])
  })
})
