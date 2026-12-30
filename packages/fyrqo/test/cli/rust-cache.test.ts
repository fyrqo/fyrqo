import { afterEach, beforeEach, expect, test } from 'bun:test'
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { cleanCache, markUsed, unitsOf, whileBuilding } from '../../src/cli/rust-cache.ts'

const HOUR = 3_600_000
let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fyrqo-rust-cache-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const put = (path: string, bytes: number): void => {
  mkdirSync(dirname(join(dir, path)), { recursive: true })
  writeFileSync(join(dir, path), 'x'.repeat(bytes))
}
/** The folder of a unit with one file, used so many hours ago. */
function unit(path: string, hours: number, bytes = 1000): string {
  put(join(path, 'out/lib.rlib'), bytes)
  const at = new Date(Date.now() - hours * HOUR)
  utimesSync(join(dir, path), at, at)
  return join(dir, path)
}
const [A, B, C] = ['a'.repeat(16), 'b'.repeat(16), 'c'.repeat(16)]

test('what was not used for the longest time goes, until the rest is small enough', async () => {
  const [old, mid, late] = [
    unit(`debug/build/serde/${A}`, 90),
    unit(`release/build/serde/${B}`, 50),
    unit(`wasm32-unknown-unknown/release/build/serde/${C}`, 20),
  ]
  const steps = unit('debug/incremental/app-1abc', 70)
  expect(await cleanCache(dir, 2500)).toBe(2000)
  expect([old, steps, mid, late].map(existsSync)).toEqual([false, false, true, true])
  // Neither an empty folder nor anything of its own is left.
  expect(existsSync(join(dir, 'debug/build/serde'))).toBe(false)
  expect(readdirSync(join(dir, '.fyrqo'))).toEqual(['looked'])
  // The next build does not look again.
  expect(await cleanCache(dir, 1)).toBe(0)
  expect(await cleanCache(dir, 1500, Date.now() + 2 * HOUR)).toBe(1000)
})

test('all of an app goes together, and nothing of another one', async () => {
  for (const id of ['1abc', '2abc']) {
    unit(`release/build/fyrqo-app-app-${id}/${A}`, id === '1abc' ? 80 : 30)
    linkSync(
      join(dir, `release/build/fyrqo-app-app-${id}/${A}/out/lib.rlib`),
      join(dir, `release/app-${id}`),
    )
    put(`release/app-${id}.d`, 10)
  }
  unit(`release/build/fyrqo-addon-3abc/${A}`, 80)
  for (const file of ['libfyrqo_addon_3abc.so', 'libfyrqo_addon_3abc.d']) put(`release/${file}`, 10)
  // A file with two names counts once.
  expect(await cleanCache(dir, 1100)).toBe(2030)
  expect(readdirSync(join(dir, 'release')).sort()).toEqual(['app-2abc', 'app-2abc.d', 'build'])
  expect(readdirSync(join(dir, 'release/build'))).toEqual(['fyrqo-app-app-2abc'])
})

test('what a build has just used stays, however large it is, and so does all of an older Cargo', async () => {
  const used = unit(`debug/build/tokio/${A}`, 90)
  const own = unit(`debug/build/fyrqo-app-app-1/${B}`, 90)
  const older = ['debug/deps/libserde.rlib', `debug/build/serde-${C}/output`]
  for (const file of older) put(file, 5000)
  markUsed([used], join(dir, 'debug'), 'fyrqo-app-app-1')
  expect(await cleanCache(dir, 1)).toBe(0)
  expect([used, own, ...older.map((file) => join(dir, file))].every(existsSync)).toBe(true)
})

test('0 removes nothing', async () => {
  const old = unit(`debug/build/serde/${A}`, 90)
  expect(await cleanCache(dir, 0)).toBe(0)
  expect(existsSync(old)).toBe(true)
})

test('nothing goes while a build runs, and a build waits while something goes', async () => {
  const old = unit(`debug/build/serde/${A}`, 90)
  await whileBuilding(dir, async () => {
    expect(await cleanCache(dir, 1)).toBe(0)
  })
  expect(existsSync(old)).toBe(true)
  // Another process that cleans, and one that ended long ago without taking its note away.
  const note = join(dir, '.fyrqo', `clean-${process.ppid}-0`)
  writeFileSync(note, '')
  const gone = join(dir, '.fyrqo', 'build-999999999-0')
  writeFileSync(gone, '')
  utimesSync(gone, new Date(0), new Date(0))
  let begun = false
  const build = whileBuilding(dir, async () => {
    begun = true
  })
  await Bun.sleep(60)
  expect(begun).toBe(false)
  rmSync(note)
  await build
  expect(begun).toBe(true)
  expect(await cleanCache(dir, 1)).toBe(1000)
  expect(existsSync(gone)).toBe(false)
})

test('a folder that Fyrqo makes says that backups can leave it out', async () => {
  const made = join(dir, 'new')
  await whileBuilding(made, async () => {})
  expect(existsSync(join(made, 'CACHEDIR.TAG'))).toBe(true)
})

test.skipIf(!Bun.which('cargo'))(
  'Cargo names each unit that a build used, also a fresh one',
  async () => {
    const crate = (name: string, more: string, files: Record<string, string>): void => {
      const about = `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2024"\n${more}`
      for (const [file, text] of Object.entries({ 'Cargo.toml': about, ...files })) {
        put(join(name, file), 0)
        writeFileSync(join(dir, name, file), text)
      }
    }
    crate('fyrqo-app-app-1', '[dependencies]\nused = { path = "../used" }\n[workspace]\n', {
      'src/main.rs': 'fn main() { println!("{}", used::one()) }',
    })
    crate('used', 'build = "build.rs"\n', {
      'src/lib.rs': 'pub fn one() -> i32 { 1 }',
      'build.rs': 'fn main() {}',
    })
    const target = join(dir, 'target')
    const manifest = join(dir, 'fyrqo-app-app-1/Cargo.toml')
    const build = (): string[] => {
      const { stdout } = Bun.spawnSync(
        ['cargo', 'build', '--manifest-path', manifest, '--message-format=json-render-diagnostics'],
        { env: { ...process.env, CARGO_TARGET_DIR: target }, stderr: 'ignore' },
      )
      return unitsOf(String(stdout)).sort()
    }
    const units = build()
    const all = readdirSync(join(target, 'debug/build/used')).map((id) =>
      join(target, 'debug/build/used', id),
    )
    // An older Cargo has no folder for each unit: then nothing is marked, and nothing removed.
    expect(units).toEqual(all.sort())
    expect(build()).toEqual(units)
  },
  60_000,
)
