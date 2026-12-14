/**
 * `types/data.d.ts`: `fyrqo sync` gives `ctx.db`, `ctx.kvs` and the rest the types of the app's drivers and named
 * stores, so a driver's own methods need no cast.
 */
import { expect, test } from 'bun:test'
import { readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { dataTypes, hooksModule, writeAppTypes } from '../../src/cli/app-types.ts'

const app = join(import.meta.dir, 'fixtures', 'typed-drivers')
const work = join(app, '.fyrqo')
const data = {
  kvs: { sessions: { driver: 'sqlite' as const } },
  dbs: { analytics: { driver: 'sqlite' as const } },
}

test('names the hooks module and the named stores of the options', () => {
  const text = dataTypes(join(work, 'types'), { hooksFile: join(app, 'src', 'hooks.ts'), data })
  expect(text).toContain('hooks: typeof import("../../src/hooks.ts")')
  expect(text).toContain('kvs: "sessions"')
  expect(text).toContain('dbs: "analytics"')
  // Without a hooks module or named stores: nothing to name.
  expect(dataTypes(join(work, 'types'), { hooksFile: undefined, data: undefined })).toContain(
    '  interface DataRegistry {\n    kvs: never\n    dbs: never\n  }',
  )
  expect(hooksModule(join(app, 'src', 'hooks'))).toBe(join(app, 'src', 'hooks.ts'))
  expect(hooksModule(join(app, 'src', 'none'))).toBeUndefined()
})

test('types ctx.db as the driver, and the named stores by name (tsc)', () => {
  rmSync(work, { recursive: true, force: true })
  writeAppTypes(work, { hooksFile: hooksModule(join(app, 'src', 'hooks')), data })
  expect(readFileSync(join(work, 'types', 'data.d.ts'), 'utf8')).toContain('interface DataRegistry')
  const tsc = join(dirname(Bun.resolveSync('typescript/package.json', app)), 'bin', 'tsc')
  const proc = Bun.spawnSync([process.execPath, tsc, '-p', join(app, 'tsconfig.json')])
  expect(proc.stdout.toString() + proc.stderr.toString()).toBe('')
  expect(proc.exitCode).toBe(0)
}, 120_000)
