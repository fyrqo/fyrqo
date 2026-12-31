/**
 * WebAssembly as Rust source. What the code does is compared with a real engine in `e2e/random-wasm.test.ts`; here are
 * its form, and what is refused.
 */
import { describe, expect, test } from 'bun:test'
import { NotTranslated, wasmToRust } from '#compiler/wasm'
import { CASES, randomWasm, runWasm } from '../../../../scripts/random-wasm.ts'

const text = (value: string): number[] => [value.length, ...new TextEncoder().encode(value)]
const section = (id: number, ...body: number[]): number[] => [id, body.length, ...body]
/** A module whose `main` takes two `i64` and gives one. `more`: sections before that of the code. */
const module = (code: readonly number[], more: readonly number[] = [], name = 'main') =>
  new Uint8Array([
    ...[0, 0x61, 0x73, 0x6d, 1, 0, 0, 0],
    ...section(1, 1, 0x60, 2, 0x7e, 0x7e, 1, 0x7e),
    ...section(3, 1, 0),
    ...section(7, 1, ...text(name), 0, 0),
    ...more,
    ...section(10, 1, code.length + 2, 0, ...code, 0x0b),
  ])
/** The lines of the only function, without its first and last one. */
const lines = (code: readonly number[]): string[] => {
  const all = wasmToRust(module(code)).split('\n')
  const from = all.findIndex((line) => line.startsWith('fn f0('))
  return all.slice(from + 1, all.indexOf('}', from))
}

describe('WebAssembly as Rust', () => {
  test('is a function that asks for room on the stack, with an expression for what is on that of the module', () => {
    // local.get 0, local.get 1, i64.add, i64.const -3, i64.xor
    const code = [0x20, 0, 0x20, 1, 0x7c, 0x42, 0x7d, 0x85]
    expect(wasmToRust(module(code))).toContain(
      'fn f0(m: &mut wasm::Machine, mut l0: i64, mut l1: i64) -> wasm::Answer<i64> {\nlet _deep = m.deeper::<2>()?;',
    )
    expect(lines(code)).toMatchInlineSnapshot(`
      [
        "let _deep = m.deeper::<2>()?;",
        "Ok((l0.wrapping_add(l1) ^ (-3i64)))",
      ]
    `)
  })

  test('each turn of a loop counts, so that one without an end can be stopped', () => {
    // loop, br 0, end, unreachable
    expect(lines([0x03, 0x40, 0x0c, 0, 0x0b, 0x00])).toMatchInlineSnapshot(`
      [
        "let _deep = m.deeper::<3>()?;",
        "'b0: loop { m.turn()?;",
        "continue 'b0;",
        "};",
        "return Err(wasm::unreachable());",
      ]
    `)
  })

  test('has its data and its first function in `CODE`', () => {
    const data = section(11, 1, 0, 0x41, 16, 0x0b, 3, 0x61, 0x22, 0xff)
    const bytes = new Uint8Array([...module([0x42, 0]), ...data])
    expect(wasmToRust(bytes)).toContain(
      String.raw`wasm::Code::new(&[(16, b"a\x22\xff"),], |m, top| f0(m, top, 0)`,
    )
  })

  /** With a memory of its own, as Duoryn writes it since 0.21: two pages, of 4,096 at most. */
  const own = (mask: readonly number[]): Uint8Array =>
    new Uint8Array([
      ...[0, 0x61, 0x73, 0x6d, 1, 0, 0, 0],
      ...section(1, 1, 0x60, 2, 0x7e, 0x7e, 1, 0x7e),
      ...section(3, 2, 0, 0),
      ...section(5, 1, 1, 2, 0x80, 0x20),
      // i32.const 65536, and the mask.
      ...section(6, 2, 0x7f, 0, 0x41, 0x80, 0x80, 4, 0x0b, 0x7f, 0, 0x41, ...mask, 0x0b),
      ...section(
        7,
        ...[5, ...text('memory'), 2, 0, ...text('top'), 3, 0, ...text('mask'), 3, 1],
        ...[...text('main'), 0, 0, ...text('again'), 0, 1],
      ),
      ...section(10, 2, 4, 0, 0x42, 0, 0x0b, 4, 0, 0x42, 0, 0x0b),
    ])

  test('with a memory of its own: how large it is, where its stack ends, and what a second call goes on with', () => {
    expect(wasmToRust(own([0xff, 0xff, 0xff, 0xff, 0]))).toContain(
      'wasm::Code::own(&[], |m, top| f0(m, top, 0).map(drop), |m, top| f1(m, top, 0).map(drop), 65536, 131072);',
    )
    // Addresses that mean other places than the host's memory has.
    expect(() => wasmToRust(own([0xff, 0xff, 0]))).toThrow(NotTranslated)
  })

  for (const [what, code, more] of [
    ['an instruction that nobody writes', [0x20, 0, 0xfd, 0xff, 1], []],
    ['a function without an end', [0x42], []],
    ['a table that is not placed', [0x42, 0], [9, 2, 1, 1]],
  ] as const)
    test(`refuses ${what}`, () => {
      expect(() => wasmToRust(module(code, more))).toThrow(NotTranslated)
    })

  test('refuses what is no program', () => {
    expect(() => wasmToRust(module([0x42, 0], [], 'other'))).toThrow('no `main`')
    expect(() => wasmToRust(new Uint8Array([1, 2, 3]))).toThrow()
  })

  test('the random programs of the comparison are valid, always the same, and all have a form', () => {
    const RUNS = 12
    let ended = 0
    for (let seed = 0; seed < 25; seed++) {
      const bytes = randomWasm(seed)
      expect(randomWasm(seed)).toEqual(bytes)
      const engine = new WebAssembly.Module(bytes)
      // Few, as each run has a memory, for which Bun looks through all of its own: 20 ms after many other tests.
      if (seed < RUNS && runWasm(engine, seed % CASES)) ended++
      expect(wasmToRust(bytes)).toContain('pub static CODE')
    }
    expect(ended).toBeGreaterThan(RUNS / 4)
  })
})
