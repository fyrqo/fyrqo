import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  cloudflareDts,
  envBody,
  fallbackDts,
  MISSING_TOOLS,
  typeNames,
  workersTypesExports,
  writeCloudflareTypes,
} from '../../../src/adapters/cloudflare/types.ts'

const fixtures = join(import.meta.dir, 'fixtures')
/** `wrangler types --include-runtime=false` for all-bindings.jsonc, recorded (e2e/cloudflare.test.ts re-checks it). */
const recorded = readFileSync(join(fixtures, 'all-bindings.env.d.ts'), 'utf8')

/** The names `@cloudflare/workers-types/index.ts` exports for these bindings (checked against the real package in e2e). */
const exported = new Set([
  'Ai',
  'AnalyticsEngineDataset',
  'BrowserRun',
  'D1Database',
  'DurableObjectNamespace',
  'ExecutionContext',
  'Fetcher',
  'Hyperdrive',
  'ImagesBinding',
  'IncomingRequestCfProperties',
  'KVNamespace',
  'Queue',
  'R2Bucket',
  'SendEmail',
  'VectorizeIndex',
  'WorkerVersionMetadata',
  'Workflow',
])

test('cloudflare.d.ts for every binding kind (snapshot)', () => {
  const dts = cloudflareDts(recorded, {
    exported: (n) => exported.has(n),
    source: 'wrangler.jsonc',
  })
  expect(dts).toMatchSnapshot()
  // Only Env: none of the ambient `*.txt` / `*.wasm` modules wrangler adds.
  expect(dts).not.toContain('declare module "*.')
  expect(dts).toContain("from '@cloudflare/workers-types/index.ts'")
})

test('envBody takes the Env interface wrangler wrote, in either shape', () => {
  expect(envBody(recorded)?.split('\n')[0]?.trim()).toBe('KV: KVNamespace;')
  expect(envBody('interface Env {\n\tA: "1";\n}\n')).toBe('\tA: "1";')
  expect(envBody('declare module "x" {}')).toBeUndefined()
})

test('typeNames skips keys, strings, comments and members after a dot', () => {
  expect(
    typeNames(
      [
        '\tMODE: "App" | "Api";',
        '\tROOMS: DurableObjectNamespace<import("./worker").Room> /* Room */;',
        '\tLIST: Record<string, KVNamespace>;',
      ].join('\n'),
    ),
  ).toEqual(['DurableObjectNamespace', 'KVNamespace'])
})

test('import("./worker") paths are rebased from wrangler output to .fyrqo/types', () => {
  const dts = cloudflareDts(
    'interface __BaseEnv_Env {\n\tROOMS: DurableObjectNamespace<import("../../src/worker").Room>;\n}',
    {
      exported: (n) => exported.has(n),
      source: 'wrangler.jsonc',
      from: '/app/.fyrqo/cloudflare',
      to: '/app/.fyrqo/types',
    },
  )
  expect(dts).toContain('ROOMS: DurableObjectNamespace<import("../../src/worker").Room>;')
})

test('workersTypesExports reads the export names of workers-types', () => {
  expect([
    ...workersTypesExports(
      'export interface KVNamespace<K> {}\nexport declare abstract class D1Database {}\nexport type Ai = {}\ninterface Hidden {}\n',
    ),
  ]).toEqual(['KVNamespace', 'D1Database', 'Ai'])
})

test('without wrangler: a fallback that still compiles, and one warning per process', async () => {
  expect(fallbackDts(false)).toContain('env: Record<string, unknown>')
  expect(fallbackDts(false)).toContain('ctx: unknown')
  expect(fallbackDts(true)).toContain('ctx: ExecutionContext')
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-cf-types-'))
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(join(root, 'wrangler.jsonc'), '{ "name": "x" }')
  const logs: string[] = []
  await writeCloudflareTypes({ root, log: (m) => logs.push(m) }, {})
  await writeCloudflareTypes({ root, log: (m) => logs.push(m) }, {})
  expect(logs).toEqual([MISSING_TOOLS])
  expect(MISSING_TOOLS).toBe(
    'cloudflare: wrangler is not installed, so platform.env is untyped: `bun add -d wrangler @cloudflare/workers-types` (https://www.fyrqo.com/docs/cloudflare#setup)',
  )
  expect(readFileSync(join(root, '.fyrqo', 'types', 'cloudflare.d.ts'), 'utf8')).toBe(
    fallbackDts(false),
  )
  // The app's work folder (`workDir`), when the CLI names one.
  const workDir = join(root, 'var', 'fyrqo')
  await writeCloudflareTypes({ root, workDir, log: () => {} }, {})
  expect(readFileSync(join(workDir, 'types', 'cloudflare.d.ts'), 'utf8')).toBe(fallbackDts(false))
})
