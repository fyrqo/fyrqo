import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  cloudflareDts,
  envBody,
  fallbackDts,
  MISSING_TOOLS,
  modulesDts,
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

/** The shape of `@cloudflare/workers-types/index.d.ts`: globals, and the modules of the runtime between them. */
const GLOBALS = `interface Socket {}
declare class Request {}
declare module "cloudflare:workers" {
  export = CloudflareWorkersModule;
}
declare module "assets:*" {
  export const onRequest: PagesFunction;
}
declare module "cloudflare:sockets" {
  /** Opens a Socket, and says Hidden nowhere else. */
  export function connect(address: string | SocketAddress): Socket;
  export type Local = Socket | Hidden.Request;
}
`

test('modulesDts declares the runtime’s own modules with what they need, and none of the globals', () => {
  const names = new Set(['CloudflareWorkersModule', 'Local', 'Request', 'Socket', 'SocketAddress'])
  expect(modulesDts(GLOBALS, (n) => names.has(n))).toBe(
    `// Written by fyrqo sync from @cloudflare/workers-types. Do not edit.

declare module 'cloudflare:workers*' {
  import { CloudflareWorkersModule } from '@cloudflare/workers-types/index.ts'
  export = CloudflareWorkersModule;
}

declare module 'cloudflare:sockets*' {
  import { Socket, SocketAddress } from '@cloudflare/workers-types/index.ts'
  /** Opens a Socket, and says Hidden nowhere else. */
  export function connect(address: string | SocketAddress): Socket;
  export type Local = Socket | Hidden.Request;
}
`,
  )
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

/** The type errors of an app whose `src/worker.ts` extends Cloudflare's class, after `fyrqo sync`. */
async function check(worker: string, options: object, files: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-cf-modules-'))
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  const installed = dirname(
    Bun.resolveSync('@cloudflare/workers-types/package.json', import.meta.dir),
  )
  mkdirSync(join(root, 'node_modules', '@cloudflare'), { recursive: true })
  symlinkSync(installed, join(root, 'node_modules', '@cloudflare', 'workers-types'))
  const base = { module: 'esnext', moduleResolution: 'bundler', strict: true, skipLibCheck: true }
  const written = {
    'tsconfig.base.json': JSON.stringify({ compilerOptions: { ...base, ...options } }),
    'tsconfig.json': JSON.stringify({
      extends: './tsconfig.base.json',
      include: ['*.ts', '.fyrqo/types'],
    }),
    'worker.ts': `import { DurableObject } from 'cloudflare:workers'\n${worker}`,
    ...files,
  }
  for (const [name, text] of Object.entries(written)) writeFileSync(join(root, name), text)
  await writeCloudflareTypes({ root, log: () => {} }, {})
  const tsc = join(dirname(Bun.resolveSync('typescript/package.json', import.meta.dir)), 'bin/tsc')
  const proc = Bun.spawnSync([process.execPath, tsc, '-p', root, '--noEmit'], { cwd: root })
  return proc.stdout.toString() + proc.stderr.toString()
}

test('an app has the modules next to the types of the browser (tsc)', async () => {
  const worker = `export class Counter extends DurableObject {
  value = () => this.ctx.storage.get<number>('value')
}
export const title = document.title`
  expect(await check(worker, { lib: ['esnext', 'dom'], types: [] })).toBe('')
}, 60_000)

test('an app that has the modules already keeps its own (tsc)', async () => {
  // With the package's globals, `fetch` takes and returns those: the class has to be the one declared with them.
  const worker = `export class Door extends DurableObject {
  fetch = async (request: Request): Promise<Response> => new Response(request.url)
}`
  const lib = ['esnext']
  expect(await check(worker, { lib, types: ['@cloudflare/workers-types'] })).toBe('')
  expect(await check(worker, { lib, types: ['@cloudflare/workers-types/experimental'] })).toBe('')
  // What `wrangler types` writes has them too.
  const installed = Bun.resolveSync('@cloudflare/workers-types/index.d.ts', import.meta.dir)
  const own = { 'worker-configuration.d.ts': readFileSync(installed, 'utf8') }
  expect(await check(worker, { lib, types: [] }, own)).toBe('')
}, 120_000)
