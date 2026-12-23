/**
 * `types/data.d.ts`: `fyrqo sync` gives `ctx.db`, `ctx.kvs` and the rest the types of the app's drivers and named
 * stores, so a driver's own methods need no cast.
 */
import { expect, test } from 'bun:test'
import { readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  type DataTypesInput,
  dataTypes,
  hooksModule,
  writeAppTypes,
} from '../../src/cli/app-types.ts'

const app = join(import.meta.dir, 'fixtures', 'typed-drivers')
const work = join(app, '.fyrqo')
const data = {
  kvs: { sessions: { driver: 'sqlite' as const } },
  dbs: { analytics: { driver: 'sqlite' as const } },
}

test('names the hooks module, and the databases and named stores of the options with their drivers', () => {
  const text = dataTypes(join(work, 'types'), { hooksFile: join(app, 'src', 'hooks.ts'), data })
  expect(text).toContain('hooks: typeof import("../../src/hooks.ts")')
  expect(text).toContain('kvs: { "sessions": "sqlite"; }')
  expect(text).toContain('dbs: { "analytics": "sqlite"; }')
  // Without a hooks module or named stores: nothing to name.
  expect(dataTypes(join(work, 'types'), { hooksFile: undefined, data: undefined })).toContain(
    '  interface DataRegistry {\n    db: unknown\n    kvs: { }\n    dbs: { }\n  }',
  )
  expect(hooksModule(join(app, 'src', 'hooks'))).toBe(join(app, 'src', 'hooks.ts'))
  expect(hooksModule(join(app, 'src', 'none'))).toBeUndefined()
})

/** The type errors of an app of the fixtures, with the declarations `fyrqo sync` writes for it. */
function check(root: string, options: DataTypesInput['data']): string {
  const out = join(root, '.fyrqo')
  rmSync(out, { recursive: true, force: true })
  writeAppTypes(out, { hooksFile: hooksModule(join(root, 'src', 'hooks')), data: options })
  expect(readFileSync(join(out, 'types', 'data.d.ts'), 'utf8')).toContain('interface DataRegistry')
  const tsc = join(dirname(Bun.resolveSync('typescript/package.json', root)), 'bin', 'tsc')
  const proc = Bun.spawnSync([process.execPath, tsc, '-p', join(root, 'tsconfig.json')])
  return proc.stdout.toString() + proc.stderr.toString()
}

test('types ctx.db as the driver, and the named stores by name (tsc)', () => {
  expect(check(app, data)).toBe('')
}, 120_000)

test('names the stores of the options next to `drivers: Drivers` (tsc)', () => {
  expect(check(join(import.meta.dir, 'fixtures', 'typed-named-drivers'), data)).toBe('')
}, 120_000)

test('types the databases of the options by what their driver has (tsc)', () => {
  const options = {
    db: { driver: 'sqlite' as const },
    dbs: { edge: { driver: 'd1' as const }, native: { driver: { rust: 'my_store::db' } } },
  }
  expect(check(join(import.meta.dir, 'fixtures', 'typed-data'), options)).toBe('')
}, 120_000)
