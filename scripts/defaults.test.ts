import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ENV_RUST_FOUND } from '../packages/fyrqo/src/config/defaults/hosts.ts'
import {
  API_WRAPPER_PREFIX,
  ENV_WORK_DIR,
  EXPORT_WRAPPER_PREFIX,
  WORK_DIR,
} from '../packages/fyrqo/src/config/defaults.ts'
import { CLASSES } from './defaults-classes.ts'
import { generate, generated, withDefaults } from './gen-defaults.ts'

test('Rust and Duoryn have the TypeScript defaults', () => {
  const files = [...generated()]
  expect(files.length).toBeGreaterThan(3)
  for (const [file, code] of files) expect(readFileSync(file, 'utf8'), file).toBe(code)
})

test('the Rust file is laid out as `cargo fmt` does it', () => {
  // Only what does not fit on a line of its own either may be longer than 120 (rustfmt.toml).
  const long = generate()
    .split('\n')
    .filter((line) => line.startsWith('pub const') && line.length > 120)
  expect(long.filter((line) => line.replace(/^.*? = /, '    ').length <= 120)).toEqual([])
})

test('a number in a Duoryn file is one of the defaults', () => {
  expect(withDefaults('a.duo', 'private const DUORYN_PIECE = 1\n')).toBe(
    'private const DUORYN_PIECE = 65536\n',
  )
  expect(() => withDefaults('a.duo', 'const MINE = 5\n')).toThrow('a.duo: the constant MINE')
})

/**
 * Nothing is forced on an app without saying so (RFC 0020): every default is a config option, is set where it is
 * used, or is listed as fixed with its reason. `planned` ones should be options and are not yet: that count only
 * goes down.
 */
const SRC = join(import.meta.dir, '..', 'packages', 'fyrqo', 'src')
/** `defaults.ts` and the area files it re-exports (`config/defaults/*.ts`): every default is in one of them. */
const DEFAULTS_FILES = [
  join('config', 'defaults.ts'),
  ...readdirSync(join(SRC, 'config', 'defaults')).map((f) => join('config', 'defaults', f)),
]
const defaultsSource = DEFAULTS_FILES.map((f) => readFileSync(join(SRC, f), 'utf8')).join('\n')
const schemaSource = readdirSync(join(SRC, 'cli'))
  .filter((file) => /^schema(?:-[a-z0-9]+)?\.ts$/.test(file))
  .map((file) => readFileSync(join(SRC, 'cli', file), 'utf8'))
  .join('\n')
const names = [...defaultsSource.matchAll(/^export const ([A-Z0-9_]+)\b/gm)].flatMap((m) =>
  m[1] === undefined ? [] : [m[1]],
)
const isOption = (name: string): boolean => new RegExp(`\\bd\\.${name}\\b`).test(schemaSource)
/**
 * Defaults that should be options and are not yet. Only lower this. It rose once, from 1 to 3, when the client
 * router's prefetched pages were bounded (audit finding 09): the two bounds wait for an RFC to become options.
 */
// RFC 0019 delivered application endpoint discovery and i18n.unlocalized. Only protocol paths are fixed.
const PLANNED = 0

test('every default is a config option, set where it is used, or fixed with a reason', () => {
  const unclassified = names.filter((n) => !isOption(n) && CLASSES[n] === undefined)
  expect(
    unclassified,
    'add each to scripts/defaults-classes.ts, or make it a config option',
  ).toEqual([])
})

test('the classification has no stale entries', () => {
  const known = new Set(names)
  const stale = Object.keys(CLASSES).filter((n) => !known.has(n) || isOption(n))
  expect(
    stale,
    'no longer a default, or a config option now: remove from defaults-classes.ts',
  ).toEqual([])
})

test(`defaults that are not changeable yet: exactly ${PLANNED}`, () => {
  const planned = Object.entries(CLASSES).filter(([, c]) => c.kind === 'planned')
  expect(planned.length, 'lower PLANNED in scripts/defaults.test.ts as options land').toBe(PLANNED)
})

/** The Rust crates' sources but the generated defaults: a default only the Rust server acts on is used there. */
function rustSources(): string[] {
  const crates = join(import.meta.dir, '..', 'crates')
  return readdirSync(crates).flatMap((c) =>
    readdirSync(join(crates, c, 'src'), { recursive: true })
      .map(String)
      .filter((f) => f.endsWith('.rs') && f !== 'defaults.rs')
      .map((f) => readFileSync(join(crates, c, 'src', f), 'utf8')),
  )
}

test('every default is used: a default nothing reads is a second copy somewhere else', () => {
  const sources = readdirSync(SRC, { recursive: true })
    .map(String)
    .filter((f) => /\.(?:tsx?|duo)$/.test(f) && !DEFAULTS_FILES.includes(f))
    .map((f) => readFileSync(join(SRC, f), 'utf8'))
    .concat(rustSources())
    .join('\n')
  // A default used only to build another default (`${ASSETS_PREFIX}img/`) counts as used.
  const unused = names.filter(
    (n) => !new RegExp(`\\b${n}\\b`).test(sources) && defaultsSource.split(n).length <= 2,
  )
  expect(unused, 'used nowhere: remove it, or use it where the value is written by hand').toEqual(
    [],
  )
})

test('the Rust macros look for the work folder under the same name and variable', () => {
  // A proc-macro crate cannot depend on the `fyrqo` crate, where the generated defaults are.
  const macros = readFileSync(
    join(import.meta.dir, '..', 'crates', 'fyrqo-macros', 'src', 'routes.rs'),
    'utf8',
  )
  expect(macros).toContain(`const WORK_DIR: &str = ${JSON.stringify(WORK_DIR)};`)
  expect(macros).toContain(`const ENV_WORK_DIR: &str = ${JSON.stringify(ENV_WORK_DIR)};`)
  const found = readFileSync(
    join(import.meta.dir, '..', 'crates', 'fyrqo-macros', 'src', 'found.rs'),
    'utf8',
  )
  expect(found).toContain(`const ENV_RUST_FOUND: &str = ${JSON.stringify(ENV_RUST_FOUND)};`)
  const exportMacro = readFileSync(
    join(import.meta.dir, '..', 'crates', 'fyrqo-macros', 'src', 'lib.rs'),
    'utf8',
  )
  expect(exportMacro).toContain(
    `const EXPORT_WRAPPER_PREFIX: &str = ${JSON.stringify(EXPORT_WRAPPER_PREFIX)};`,
  )
  expect(exportMacro).toContain(
    `const API_WRAPPER_PREFIX: &str = ${JSON.stringify(API_WRAPPER_PREFIX)};`,
  )
})
