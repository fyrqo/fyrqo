import { expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Issue as OpenapiIssue, routeSchemas } from '#openapi'
import { issues } from '../../spec/check.ts'
import type * as Spec from '../../src/spec/index.ts'

type Json = { [key: string]: unknown }
const dir = join(import.meta.dir, 'fixtures')
const fixture = (name: string): unknown => JSON.parse(readFileSync(join(dir, name), 'utf8'))

test('the build files and frames in the fixtures match the schema', () => {
  for (const f of ['options.json', 'options-minimal.json'])
    expect(issues('AppOptions', fixture(f))).toEqual([])
  for (const f of ['manifest.json', 'manifest-inline.json'])
    expect(issues('ClientManifest', fixture(f))).toEqual([])
  for (const f of ['serve.json', 'serve-minimal.json'])
    expect(issues('ServeOptions', fixture(f))).toEqual([])
  for (const op of Object.values(fixture('operations.json') as Json))
    expect(issues('Operation', op)).toEqual([])
  for (const c of Object.values(fixture('channels.json') as Json))
    expect(issues('ContractSchemas', c)).toEqual([])
  const frames = fixture('frames.json') as { client: unknown[]; server: unknown[] }
  for (const f of frames.client) expect(issues('ClientFrame', f)).toEqual([])
  for (const f of frames.server) expect(issues('ServerFrame', f)).toEqual([])
})

test('the schema rejects what the runtimes would reject', () => {
  expect(issues('AppOptions', { routes: { include: ['/api'] } })).not.toEqual([])
  expect(issues('AppOptions', { cors: { origins: ['*'], typo: 1 } })).not.toEqual([])
  expect(issues('ServeOptions', { port: 70000 })).not.toEqual([])
  expect(issues('DriverOptions', { path: 'x.db' })).not.toEqual([])
  expect(issues('ClientFrame', { t: 'nope' })).not.toEqual([])
})

// Type-level: types the spec repeats from @fyrqo/openapi (which it can't import at runtime).
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const issueMatches: Equal<OpenapiIssue, Spec.Issue> = true
const operationFits: ReturnType<typeof routeSchemas> extends Spec.Operation ? true : false = true

test('types shared with @fyrqo/openapi agree (checked by tsc)', () => {
  expect([issueMatches, operationFits]).toEqual([true, true])
})

test('the generated files are up to date', () => {
  const rustfmt = Bun.which('rustfmt') ?? join(process.env.HOME ?? '', '.cargo', 'bin', 'rustfmt')
  if (!existsSync(rustfmt)) return // CI's spec check runs where Rust is installed
  const r = Bun.spawnSync(['bun', join(import.meta.dir, '..', '..', 'spec', 'gen.ts'), '--check'])
  expect(r.stderr.toString()).toBe('')
  expect(r.exitCode).toBe(0)
}, 60_000) // runs the generator and rustfmt: slower than the 5 s default on CI runners
