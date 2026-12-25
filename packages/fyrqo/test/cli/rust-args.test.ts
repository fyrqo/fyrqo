/**
 * What goes to a Rust function as an argument: all of it, or an error that says what is in the way. The crate is a
 * stand-in that gives its first argument back. `crates/fyrqo/tests/export.rs` has the same for the Rust server,
 * `e2e/rust-functions.test.ts` for WebAssembly.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { frameworkResolver } from '../../src/cli/build.ts'
import { findCrates, rustImportPlugin } from '../../src/cli/crates.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

let echo: (...args: unknown[]) => Promise<unknown>
beforeAll(async () => {
  const root = create({
    'server/Cargo.toml': '[package]\nname = "app"\n',
    'server/src/lib.rs': '#[fyrqo::export]\npub fn echo(value: Json) -> Json { value }\n',
    'addon.cjs':
      'exports.call = async (name, args) => JSON.stringify(JSON.parse(args)[0] ?? null)\n',
    'entry.ts': "export { echo } from 'rust:app'\n",
  })
  const built = await Bun.build({
    entrypoints: [join(root, 'entry.ts')],
    outdir: join(root, 'out'),
    target: 'bun',
    plugins: [
      frameworkResolver(root),
      rustImportPlugin(findCrates(root, 'server'), {
        kind: 'addon',
        file: join(root, 'addon.cjs'),
      }),
    ],
  })
  expect(built.success).toBe(true)
  ;({ echo } = await import(join(root, 'out/entry.js')))
})

const nest = (levels: number): unknown => {
  let value: unknown = null
  for (let i = 0; i < levels; i++) value = i % 2 ? [value] : { next: value }
  return value
}
/** What `echo` says of `value`. */
const refused = (value: unknown): Promise<unknown> =>
  echo(value).then(
    (got) => ({ got }),
    (e: unknown) => String(e),
  )

describe('an argument that JSON has no form for is an error', () => {
  const file = new File(['x'], 'a.txt')
  const form = new FormData()
  form.append('photo', file)
  class Pool {
    #open = 1
    count = () => this.#open
  }
  class Hidden {
    #open = 1
    count() {
      return this.#open
    }
  }
  const cyclic: Record<string, unknown> = {}
  cyclic.self = cyclic
  const cases: [name: string, value: unknown, why: string][] = [
    ['Map', new Map([[1, 2]]), 'is of the class Map'],
    ['Set', new Set([1]), 'is of the class Set'],
    ['File', file, 'is of the class File'],
    ['Promise', Promise.resolve(1), 'is of the class Promise'],
    ['Response', new Response('x'), 'is of the class Response'],
    ['an instance without fields', new Hidden(), 'is of the class Hidden'],
    ['Error', new TypeError('x'), 'is an Error'],
    ['Error with fields', Object.assign(new Error('x'), { code: 7 }), 'is an Error'],
    ['NaN', Number.NaN, 'is NaN'],
    ['Infinity', Number.POSITIVE_INFINITY, 'is Infinity'],
    ['-Infinity', Number.NEGATIVE_INFINITY, 'is -Infinity'],
    ['function', () => 1, 'is a function'],
    ['symbol', Symbol('x'), 'is a symbol'],
    ['bigint', 1n, 'is a bigint'],
    ['in an object', { at: 1, tags: new Set() }, 'has `tags`, which is of the class Set,'],
    ['deep in it', { user: { score: Number.NaN } }, 'has `user`, which is NaN,'],
    ['in an array', [1, new Map()], 'has `1`, which is of the class Map,'],
    ['a function in an array', [() => 1], 'has `0`, which is a function,'],
    [
      'in an instance with fields',
      Object.assign(new Pool(), { at: file }),
      'has `at`, which is of the class File,',
    ],
    ['ArrayBuffer', new ArrayBuffer(8), 'is of the class ArrayBuffer'],
    ['a file in a form', form, 'has `photo`, which is of the class File,'],
    ['cyclic', cyclic, 'has `self`, which is nested deeper than 100 levels,'],
    ['too deep', nest(101), 'has `next`, which is nested deeper than 100 levels,'],
  ]
  for (const [name, value, why] of cases)
    test(name, async () => {
      expect(await refused(value)).toBe(
        `TypeError: echo: argument 1 ${why} and cannot go to Rust: pass plain data`,
      )
    })
})

test('what JSON has a form for arrives as before', async () => {
  class Row {
    id = 1
    name = 'pen'
    label() {
      return this.name
    }
  }
  const form = new FormData()
  form.append('name', 'pen')
  const at = new Date(0)
  const cases: [value: unknown, arrives: unknown][] = [
    ['text', 'text'],
    [null, null],
    [undefined, null],
    [{ a: 1, b: undefined }, { a: 1 }],
    [
      [1, undefined, null],
      [1, null, null],
    ],
    [at, at.toISOString()],
    [
      { at, never: new Date(Number.NaN) },
      { at: at.toISOString(), never: null },
    ],
    [new URL('https://a.example/b'), 'https://a.example/b'],
    [-0, 0],
    [2 ** 53 + 2, 2 ** 53 + 2],
    [1e300, 1e300],
    // As JSON.stringify leaves them out.
    [{ id: 1, print: () => 'x', [Symbol('s')]: 1, mark: Symbol('m') }, { id: 1 }],
    [new Row(), { id: 1, name: 'pen' }],
    [Object.assign(Object.create(null), { a: [{ b: true }] }), { a: [{ b: true }] }],
    [Object.create({ inherited: Number.NaN }, { own: { value: 1, enumerable: true } }), { own: 1 }],
    [form, { name: 'pen' }],
    [
      [new String(''), new Number(5), new Uint8Array(), runInNewContext('({})')],
      ['', 5, {}, {}],
    ],
    [{ toJSON: () => 'its own', map: new Map() }, 'its own'],
    [nest(100), nest(100)],
  ]
  for (const [value, arrives] of cases) expect(await refused(value)).toEqual({ got: arrives })
})

test('an argument more than the function takes is not looked at', async () => {
  expect(await Promise.all([1, 2].map(echo))).toEqual([1, 2])
  expect(await echo(3, new Map())).toBe(3)
})

test('the error is the promise’s, not thrown where the function is called', async () => {
  const called = echo(Number.NaN)
  expect(called).toBeInstanceOf(Promise)
  await expect(called).rejects.toBeInstanceOf(TypeError)
})
