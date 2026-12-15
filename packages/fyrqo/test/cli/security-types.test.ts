/**
 * `types/security.d.ts`: `fyrqo sync` names the schemes of `api.security`, so `route({ security })` takes only
 * those names (RFC 0019).
 */
import { expect, test } from 'bun:test'
import { readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { securityTypes, writeAppTypes } from '../../src/cli/app-types.ts'

const app = join(import.meta.dir, 'fixtures', 'typed-security')
const work = join(app, '.fyrqo')

test('names the schemes, sorted; none named, any string goes', () => {
  expect(securityTypes(['bearer', 'apiKey'])).toContain(
    'declare module \'fyrqo/openapi\' {\n  interface ApiSecuritySchemes {\n    "apiKey": true\n    "bearer": true\n  }\n}',
  )
  expect(securityTypes([])).toContain('  interface ApiSecuritySchemes {\n  }')
})

test('route({ security }) takes only the declared names (tsc)', () => {
  rmSync(work, { recursive: true, force: true })
  writeAppTypes(work, undefined, ['bearer', 'apiKey'])
  expect(readFileSync(join(work, 'types', 'security.d.ts'), 'utf8')).toContain('"bearer": true')
  const tsc = join(dirname(Bun.resolveSync('typescript/package.json', app)), 'bin', 'tsc')
  const proc = Bun.spawnSync([process.execPath, tsc, '-p', join(app, 'tsconfig.json')])
  expect(proc.stdout.toString() + proc.stderr.toString()).toBe('')
  expect(proc.exitCode).toBe(0)
}, 120_000)
