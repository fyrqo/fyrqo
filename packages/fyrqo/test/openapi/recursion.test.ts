/**
 * Recursive schemas: the time of a check follows the size of the value, whatever its branches do. The cases are
 * shared with the Rust runtime (`crates/fyrqo/tests/schemas.rs`).
 */
import { describe, expect, test } from 'bun:test'
import Ajv from 'ajv/dist/2020'
import fixture from '../../../../crates/fyrqo/tests/fixtures/recursion.json'
import { validate } from '../../src/openapi/index.ts'

type Json = Record<string, unknown>

/** Far more than any case needs. A check that looks at a branch again on each level takes minutes. */
const LIMIT = 1000

function timed<T>(run: () => T): T {
  const start = performance.now()
  const out = run()
  expect(performance.now() - start).toBeLessThan(LIMIT)
  return out
}

const put = (around: unknown, inner: unknown): unknown => {
  if (around === '$') return inner
  if (Array.isArray(around)) return around.map((x) => put(x, inner))
  if (!around || typeof around !== 'object') return around
  return Object.fromEntries(Object.entries(around).map(([k, x]) => [k, put(x, inner)]))
}

interface Value {
  leaf: unknown
  around: unknown
  times: number
  issues: { path: string; message: string }[]
  value?: string | undefined
}

describe('shared cases', () => {
  const cases: { name: string; schema: Json; values: Value[] }[] = fixture.cases
  for (const { name, schema, values } of cases)
    test(name, () => {
      for (const { leaf, around, times, issues, value } of values) {
        let input = leaf
        for (let i = 0; i < times; i++) input = put(around, input)
        const out = timed(() => validate(schema, input))
        expect(out.issues).toEqual(issues)
        if (value) expect(JSON.stringify(out.value)).toBe(value)
      }
    })
})

/** The same numbers for a seed on each run. */
function random(seed: number) {
  let x = seed
  const next = () => {
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    return (x >>> 0) / 2 ** 32
  }
  const chance = (p: number) => next() < p
  const pick = <T>(xs: readonly T[], n = Math.floor(next() * xs.length)) => xs.slice(n)[0]
  const some = <T>(make: () => T) => Array.from({ length: 1 + Math.floor(next() * 3) }, make)
  return { chance, pick, some }
}
type Random = ReturnType<typeof random>

const NAMES = ['A', 'B', 'C']
const KEYS = ['a', 'b', 'op']

/** A schema with references to `NAMES`. `inside` a list or object it may recurse. */
function anySchema(r: Random, size: number, inside: boolean): Json {
  if (inside && r.chance(0.45)) return { $ref: `#/$defs/${r.pick(NAMES)}` }
  const child = (into = inside) => anySchema(r, size - 1, into)
  const scalar = r.pick([
    { type: 'integer', minimum: 1 },
    { type: ['string', 'null'], maxLength: 1 },
    { const: 'x' },
    { enum: ['x', 1, true] },
  ])
  if (size <= 0) return scalar ?? {}
  const properties = Object.fromEntries(
    KEYS.filter(() => r.chance(0.7)).map((k) => [k, child(true)]),
  )
  const object = { type: 'object', properties, required: KEYS.filter(() => r.chance(0.2)) }
  const branches = r.pick(['anyOf', 'oneOf', 'allOf']) ?? 'anyOf'
  return (
    r.pick([
      { type: 'array', items: child(true) },
      { type: 'object', additionalProperties: r.chance(0.3) ? false : child(true) },
      { [branches]: r.some(child) },
      { ...object, [branches]: r.some(child) },
      { ...object, not: child() },
      object,
    ]) ?? {}
  )
}

/** A value of at most `room.left` lists and objects, one inside another up to `depth`. */
function anyValue(r: Random, depth: number, room: { left: number }): unknown {
  if (depth <= 0 || room.left-- <= 0) return r.pick(['x', 'yy', 1, 0, true, null])
  const less = () => anyValue(r, r.chance(0.6) ? depth - 1 : depth - 4, room)
  if (r.chance(0.35)) return r.some(less)
  return Object.fromEntries([...KEYS, 'z'].filter(() => r.chance(0.6)).map((k) => [k, less()]))
}

describe('random schemas', () => {
  const schemas = (count: number) =>
    Array.from({ length: count }, (_, i) => {
      const r = random(i * 7919 + 1)
      const $defs = Object.fromEntries(NAMES.map((name) => [name, anySchema(r, 3, false)]))
      return { r, schema: { $ref: '#/$defs/A', $defs } }
    })

  test('a deep value is checked in the time of its size', () => {
    for (const { r, schema } of schemas(400))
      for (const depth of [20, 40, 60]) {
        const value = anyValue(r, depth, { left: 400 })
        timed(() => validate(schema, value))
      }
  })

  test('a value fits when another validator says so', () => {
    const verdicts = new Set<boolean>()
    for (const { r, schema } of schemas(80)) {
      const fits = new Ajv({ strict: false }).compile(schema)
      for (let i = 0; i < 20; i++) {
        const value = anyValue(r, i % 5, { left: 20 })
        const verdict = validate(schema, value).issues.length === 0
        if (verdict !== fits(value)) expect({ schema, value, verdict }).toBeUndefined()
        verdicts.add(verdict)
      }
    }
    expect(verdicts.size).toBe(2)
  })
})

// As in `crates/fyrqo/tests/schemas.rs`.
test('a constant is compared 64 levels deep', () => {
  const issues = (levels: number, inner: string) => {
    const value: unknown = JSON.parse('['.repeat(levels) + inner + ']'.repeat(levels))
    return validate({ const: value }, structuredClone(value), '', false).issues.length
  }
  expect([
    issues(63, '[]'),
    issues(64, '1'),
    issues(64, '[]'),
    issues(64, '{}'),
    issues(65, '1'),
  ]).toEqual([0, 0, 1, 1, 1])
})
