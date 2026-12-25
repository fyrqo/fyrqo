/** The Rust functions as WebAssembly: how the module is called, what a panic leaves, and what its crates import. */
import { afterAll, expect, test } from 'bun:test'
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { frameworkResolver } from '../../src/cli/build.ts'
import { findCrates, rustImportPlugin } from '../../src/cli/crates.ts'
import { wasmHost, writeGlue } from '../../src/cli/rust-wasm.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const text = (value: string): number[] => [value.length, ...Buffer.from(value)]
/** A number as Wasm has it. Names, places and counts here are short enough for one byte. */
const size = (n: number): number[] => (n < 128 ? [n] : [(n & 127) | 128, ...size(n >> 7)])
const section = (id: number, ...items: number[][]): number[] => {
  const body = [items.length, ...items.flat()]
  return [id, ...size(body.length), ...body]
}
const wasm = (...sections: number[][]): Uint8Array =>
  new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...sections.flat()])

const [I32, I64] = [0x7f, 0x7e]
/** `i64.const` of a text's place and length, as the module gives one: `(at << 32) | length`. */
const place = (at: number, length: number): number[] => {
  const out = [0x42]
  for (let n = (BigInt(at) << 32n) | BigInt(length); ; n >>= 7n) {
    const byte = Number(n & 0x7fn)
    if (n >> 7n === 0n && byte < 0x40) return [...out, byte]
    out.push(byte | 0x80)
  }
}
const code = (...body: number[]): number[] => [body.length + 2, 0, ...body, 0x0b]
const ANSWER = '{"ok":7}'
const PANIC = 'panicked at src/lib.rs:5:9'
/**
 * What cargo makes of an app with `fine` and `broken`, by hand. After a panic nothing in the instance works any more,
 * as with a lock that a function held when it panicked.
 */
const MODULE = wasm(
  section(
    1,
    [0x60, 1, I32, 1, I32],
    [0x60, 2, I32, I32, 1, I64],
    [0x60, 2, I32, I32, 0],
    [0x60, 0, 1, I64],
  ),
  section(3, [0], [1], [2], [3]),
  section(5, [0, 1]),
  // Whether it has panicked.
  section(6, [I32, 1, 0x41, 0, 0x0b]),
  section(
    7,
    [...text('memory'), 2, 0],
    [...text('fyrqo_alloc'), 0, 0],
    [...text('fyrqo_call'), 0, 1],
    [...text('fyrqo_free'), 0, 2],
    [...text('fyrqo_panic'), 0, 3],
  ),
  section(
    10,
    code(0x41, 0x80, 0x10),
    code(
      // if (panicked) unreachable
      ...[0x23, 0, 0x04, 0x40, 0x00, 0x0b],
      // if (input[13] === 'b') { panicked = true; unreachable }: the first letter of the name after `{"name":"app.`
      ...[0x20, 0, 0x2d, 0, 13, 0x41, 0xe2, 0, 0x46, 0x04, 0x40, 0x41, 1, 0x24, 0, 0x00, 0x0b],
      ...place(64, ANSWER.length),
    ),
    code(),
    code(...place(128, PANIC.length)),
  ),
  section(11, [0, 0x41, 0xc0, 0, 0x0b, ...text(ANSWER)], [0, 0x41, 0x80, 1, 0x0b, ...text(PANIC)]),
)

test('a panic ends its own call: the next one gets a new instance, also one that waited beside it', async () => {
  const root = create({
    'server/Cargo.toml': '[package]\nname = "app"\n',
    'server/src/lib.rs':
      '#[fyrqo::export]\npub fn fine() -> u32 { 7 }\n#[fyrqo::export]\npub fn broken() {}\n',
    'entry.ts': "export { broken, fine } from 'rust:app'\n",
  })
  const out = join(root, 'out')
  const built = await Bun.build({
    entrypoints: [join(root, 'entry.ts')],
    outdir: out,
    plugins: [
      frameworkResolver(root),
      rustImportPlugin(findCrates(root, 'server'), { kind: 'wasm', file: './fyrqo-addon.wasm' }),
    ],
  })
  expect(built.success).toBe(true)
  writeFileSync(join(out, 'fyrqo-addon.wasm'), MODULE)
  const { broken, fine } = await import(join(out, 'entry.js'))
  expect(await fine()).toBe(7)
  // The log says which function it was, where, and why.
  await expect(broken()).rejects.toThrow(`app.broken ${PANIC}`)
  expect(await fine()).toBe(7)
  const together = await Promise.allSettled([broken(), fine(), broken(), fine()])
  expect(together.map((one) => one.status)).toEqual([
    'rejected',
    'fulfilled',
    'rejected',
    'fulfilled',
  ])
  expect(await fine()).toBe(7)
})

/** A folder as cargo leaves it, with a module that imports `names` from `from`, and what that crate locks. */
function needs(from: string, ...names: string[]): [dir: string, file: string] {
  const dir = create({ 'Cargo.lock': 'name = "wasm-bindgen"\nversion = "0.0.1"\n' })
  const imports = names.map((name) => [...text(from), ...text(name), 0, 0])
  const file = join(dir, 'app.wasm')
  writeFileSync(file, wasm(section(1, [0x60, 0, 0]), section(2, ...imports)))
  return [dir, file]
}

test('the build stops at what the module imports and no host has', async () => {
  await expect(wasmHost(...needs('env', 'sqlite3_open', 'sqlite3_step'))).rejects.toThrow(
    'does not have: env.sqlite3_open, env.sqlite3_step\n',
  )
})

test('for JavaScript of its crates the build asks for wasm-bindgen, at the version they use', async () => {
  const names = ['__wbg_getTime_edc91481cbc4cd78', '__wbg_new_0_36d738a0c8cfac43']
  const module = needs('__wbindgen_placeholder__', ...names, '__wbindgen_describe')
  const said = String(await wasmHost(...module).catch((e: unknown) => e))
  expect(said).toContain('use JavaScript (getTime, new_0) where they run as WebAssembly')
  expect(said).toContain('needs wasm-bindgen 0.0.1')
  expect(said).toContain('cargo install wasm-bindgen-cli --version 0.0.1 --locked')
})

test('a module that imports nothing is shipped as cargo made it', async () => {
  const [dir] = needs('env')
  const file = join(dir, 'plain.wasm')
  writeFileSync(file, MODULE)
  expect(await wasmHost(dir, file)).toEqual({ wasm: file })
})

test('each instance has its own copy of the code that keeps its memory', async () => {
  const dir = create({
    'index_bg.js': `import { shared } from './snippets/one/inline0.js'
let wasm
export function __wbg_set_wasm(val) { wasm = val }
export function read() { return wasm }
export function same() { return shared }
export class Point {}
`,
    'snippets/one/inline0.js': 'export const shared = {}\n',
  })
  const file = await writeGlue(dir, ['snippets/one/inline0.js'])
  mkdirSync(join(dir, 'moved/snippets/one'), { recursive: true })
  for (const path of ['glue.js', 'snippets/one/inline0.js'])
    copyFileSync(join(dir, path), join(dir, 'moved', path))
  expect(file).toBe(join(dir, 'glue.js'))
  const { host } = await import(join(dir, 'moved/glue.js'))
  const [a, b] = [host(), host()].map((imports) => imports['./index_bg.js'])
  a.__wbg_set_wasm('first')
  b.__wbg_set_wasm('second')
  expect([a.read(), b.read()]).toEqual(['first', 'second'])
  expect(a.same()).toBe(b.same())
  expect(new a.Point()).not.toBeInstanceOf(b.Point)
  expect(Object.keys(host())).toEqual(['./snippets/one/inline0.js', './index_bg.js'])
})
