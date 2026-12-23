/**
 * Cloudflare with the real tools (RFC 0003), installed on first run into .fyrqo/cloudflare-e2e:
 *
 * - a canary for Wrangler under Bun (Wrangler doesn't support Bun officially): `wrangler types
 *   --include-runtime=false` and `getPlatformProxy()` must keep working;
 * - typegen: wrangler's output for every binding kind matches the recorded fixture the unit
 *   snapshot uses, and the generated `cloudflare.d.ts` compiles against the real
 *   `@cloudflare/workers-types` with `ctx.platform.env.X` typed;
 * - `fyrqo dev`: a route reads and writes a local KV binding from wrangler.jsonc through
 *   `ctx.platform.env`, keeps its data across a rebuild, and picks up a config change.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import type { Subprocess } from 'bun'
import { cloudflareAdapter } from '../packages/fyrqo/src/adapters/cloudflare/index.ts'
import {
  cloudflareDts,
  envBody,
  workersTypesExports,
} from '../packages/fyrqo/src/adapters/cloudflare/types.ts'

const root = join(import.meta.dir, '..')
const tools = join(root, '.fyrqo', 'cloudflare-e2e')
const fixtures = join(root, 'packages', 'fyrqo', 'test', 'adapters', 'cloudflare', 'fixtures')
const quiet = { CI: '1', WRANGLER_SEND_METRICS: 'false' }

beforeAll(() => {
  if (
    existsSync(join(tools, 'node_modules', 'wrangler')) &&
    existsSync(join(tools, 'node_modules', '@cloudflare', 'workers-types'))
  )
    return
  mkdirSync(tools, { recursive: true })
  writeFileSync(join(tools, 'package.json'), '{"private":true,"type":"module"}')
  const r = Bun.spawnSync(['bun', 'add', 'wrangler@4', '@cloudflare/workers-types@5'], {
    cwd: tools,
    stdout: 'ignore',
    stderr: 'inherit',
  })
  if (r.exitCode !== 0) throw new Error('Installing wrangler and @cloudflare/workers-types failed')
}, 300_000)

/** A fresh app folder inside the tools folder, so wrangler resolves from it like an installed dependency. */
function appDir(name: string): string {
  const dir = join(tools, name)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(join(dir, 'node_modules'), { recursive: true })
  symlinkSync(join(root, 'packages', 'fyrqo'), join(dir, 'node_modules', 'fyrqo'), 'dir')
  return dir
}

test('wrangler types under Bun: every binding kind, as recorded; cloudflare.d.ts type-checks', async () => {
  const app = appDir('types-app')
  cpSync(join(fixtures, 'all-bindings.jsonc'), join(app, 'wrangler.jsonc'))
  const logs: string[] = []
  await cloudflareAdapter().types({ root: app, log: (m) => logs.push(m) })
  expect(logs).toEqual([])
  // Wrangler's Env, as the unit snapshot (packages/fyrqo/test/adapters/cloudflare) records it.
  const fresh = readFileSync(join(app, '.fyrqo', 'cloudflare', 'env.d.ts'), 'utf8')
  const recorded = readFileSync(join(fixtures, 'all-bindings.env.d.ts'), 'utf8')
  expect(envBody(fresh)).toBe(envBody(recorded) as string)
  // Every type it imports exists in the real @cloudflare/workers-types.
  const exported = workersTypesExports(
    readFileSync(join(tools, 'node_modules', '@cloudflare', 'workers-types', 'index.ts'), 'utf8'),
  )
  const dts = readFileSync(join(app, '.fyrqo', 'types', 'cloudflare.d.ts'), 'utf8')
  expect(dts).toBe(
    cloudflareDts(fresh, {
      exported: (n) => exported.has(n),
      source: 'wrangler.jsonc',
      from: join(app, '.fyrqo', 'cloudflare'),
      to: join(app, '.fyrqo', 'types'),
    }),
  )
  // Unchanged config: no second wrangler run (the hash matches), same file.
  const stamp = readFileSync(join(app, '.fyrqo', 'cloudflare', 'types.hash'), 'utf8')
  await cloudflareAdapter().types({ root: app, log: (m) => logs.push(m) })
  expect(readFileSync(join(app, '.fyrqo', 'cloudflare', 'types.hash'), 'utf8')).toBe(stamp)

  // Loaders, hooks and channels typed from it, with the DOM lib in the same program.
  mkdirSync(join(app, 'src'))
  writeFileSync(
    join(app, 'src', 'use.ts'),
    `import type { RequestContext } from 'fyrqo'
import type { HookContext } from 'fyrqo/server'

export async function loader({ platform }: RequestContext): Promise<string | null> {
  await platform.env.DB.prepare('select 1').first()
  await platform.env.JOBS.send({ id: 1 })
  platform.ctx.waitUntil(platform.env.FILES.delete('old'))
  const mode: 'app' = platform.env.FYRQO_MODE
  void mode
  return platform.env.KV.get('k')
}
export const hook = (ctx: HookContext): string => ctx.platform.env.API_KEY
export const country = (ctx: RequestContext): unknown => ctx.platform.cf.country
export const page = (): Element | null => document.querySelector('main')
// @ts-expect-error: not a binding of this app
export const missing = (ctx: RequestContext): unknown => ctx.platform.env.NOPE
`,
  )
  // Cloudflare's own modules, with the bindings of the app.
  writeFileSync(
    join(app, 'src', 'counter.ts'),
    `import { DurableObject, env } from 'cloudflare:workers'

export class Counter extends DurableObject {
  async value(): Promise<number> {
    return (await this.ctx.storage.get<number>('value')) ?? 0
  }
}
export const key = (): string => env.API_KEY
// @ts-expect-error: not a binding of this app
export const missing = (): unknown => env.NOPE
`,
  )
  writeFileSync(
    join(app, 'tsconfig.json'),
    JSON.stringify({
      extends: join(root, 'tsconfig.json'),
      include: ['src', '.fyrqo/types'],
      exclude: [],
    }),
  )
  const tsc = join(dirname(Bun.resolveSync('typescript/package.json', root)), 'bin', 'tsc')
  const proc = Bun.spawnSync([process.execPath, tsc, '-p', join(app, 'tsconfig.json')])
  expect(proc.stdout.toString() + proc.stderr.toString()).toBe('')
  expect(proc.exitCode).toBe(0)
}, 120_000)

test('wrangler types with src/worker.ts as main: Durable Object namespaces typed from the class', async () => {
  const app = appDir('worker-types-app')
  writeFileSync(
    join(app, 'wrangler.jsonc'),
    '{ "name": "rooms", "durable_objects": { "bindings": [{ "name": "COUNTER", "class_name": "Counter" }] } }',
  )
  writeFileSync(join(app, '.dev.vars'), 'TOKEN=dev\n')
  mkdirSync(join(app, 'src'))
  writeFileSync(
    join(app, 'src', 'worker.ts'),
    `import { DurableObject } from 'cloudflare:workers'
export class Counter extends DurableObject {
  async add(by: number): Promise<number> {
    return by
  }
}
`,
  )
  writeFileSync(
    join(app, 'src', 'use.ts'),
    `import type { RequestContext } from 'fyrqo'
export async function loader({ platform }: RequestContext): Promise<number> {
  const stub = platform.env.COUNTER.get(platform.env.COUNTER.idFromName('a'))
  const token: string = platform.env.TOKEN
  void token
  return stub.add(1)
}
`,
  )
  await cloudflareAdapter().types({ root: app, srcDir: join(app, 'src'), log: () => {} })
  const dts = readFileSync(join(app, '.fyrqo', 'types', 'cloudflare.d.ts'), 'utf8')
  expect(dts).toContain('src/worker')
  expect(dts).toContain('TOKEN')
  writeFileSync(
    join(app, 'tsconfig.json'),
    JSON.stringify({
      extends: join(root, 'tsconfig.json'),
      compilerOptions: { types: ['@cloudflare/workers-types'] },
      // Here `fyrqo` is its sources, which read `import.meta.env`; the package has declarations without it.
      include: ['src', '.fyrqo/types', join(root, 'scripts', 'workers-env.d.ts')],
      exclude: [],
    }),
  )
  const tsc = join(dirname(Bun.resolveSync('typescript/package.json', root)), 'bin', 'tsc')
  const proc = Bun.spawnSync([process.execPath, tsc, '-p', join(app, 'tsconfig.json')])
  expect(proc.stdout.toString() + proc.stderr.toString()).toBe('')
  expect(proc.exitCode).toBe(0)
}, 120_000)

test('getPlatformProxy under Bun (canary)', async () => {
  const app = appDir('proxy-app')
  writeFileSync(
    join(app, 'wrangler.jsonc'),
    '{ "name": "canary", "kv_namespaces": [{ "binding": "KV", "id": "local" }] }',
  )
  const handle = await cloudflareAdapter({ dev: { persist: false } }).devPlatform({
    root: app,
    log: () => {},
  })
  try {
    const env = handle?.platform.env as {
      KV: { put(k: string, v: string): Promise<void>; get(k: string): Promise<string | null> }
    }
    await env.KV.put('k', 'v')
    expect(await env.KV.get('k')).toBe('v')
  } finally {
    await handle?.dispose()
  }
}, 60_000)

let dev: Subprocess | undefined
afterAll(async () => {
  dev?.kill('SIGTERM')
  await dev?.exited
})

test('fyrqo dev: ctx.platform.env.KV is a local binding, across rebuilds and config changes', async () => {
  const app = appDir('dev-app')
  cpSync(join(root, 'packages', 'create-fyrqo', 'template'), app, { recursive: true })
  writeFileSync(join(app, 'package.json'), '{"type":"module","private":true}')
  writeFileSync(
    join(app, 'fyrqo.config.ts'),
    `import { cloudflareAdapter } from 'fyrqo/adapters/cloudflare'
import { defineConfig } from 'fyrqo/config'

// platform.env is not portable to the Rust runtime yet (RFC 0003 step 12).
export default defineConfig({ adapter: cloudflareAdapter(), portable: false })
`,
  )
  const config = (greeting: string): string =>
    `// The app's own config: Fyrqo reads it, wrangler simulates it.
{
  "name": "dev-app",
  "kv_namespaces": [{ "binding": "COUNTS", "id": "local" }],
  "vars": { "GREETING": "${greeting}" },
}
`
  writeFileSync(join(app, 'wrangler.jsonc'), config('hi'))
  mkdirSync(join(app, 'src', 'routes', 'api', 'count'), { recursive: true })
  const endpoint = join(app, 'src', 'routes', 'api', 'count', '+server.ts')
  const source = `import type { RequestContext } from 'fyrqo'

export async function GET({ platform }: RequestContext): Promise<Response> {
  const n = Number((await platform.env.COUNTS.get('n')) ?? '0') + 1
  await platform.env.COUNTS.put('n', String(n))
  return Response.json({ n, greeting: platform.env.GREETING })
}
`
  writeFileSync(endpoint, source)
  const port = 4995
  dev = Bun.spawn(
    ['bun', join(root, 'packages', 'fyrqo', 'bin', 'fyrqo.ts'), 'dev', '--port', String(port)],
    { cwd: app, env: { ...process.env, ...quiet }, stdout: 'ignore', stderr: 'ignore' },
  )
  const count = async (): Promise<{ n: number; greeting: string }> => {
    const r = await fetch(`http://localhost:${port}/api/count`)
    if (r.status !== 200) throw new Error(String(r.status))
    return (await r.json()) as { n: number; greeting: string }
  }
  const until = async <T>(check: () => Promise<T | undefined>): Promise<T> => {
    for (let i = 0; i < 300; i++) {
      const v = await check().catch(() => undefined)
      if (v !== undefined) return v
      await Bun.sleep(100)
    }
    throw new Error('timed out')
  }
  const first = await until(count)
  expect(first.greeting).toBe('hi')
  expect((await count()).n).toBe(first.n + 1)
  // Typegen ran for the dev server too.
  expect(readFileSync(join(app, '.fyrqo', 'types', 'cloudflare.d.ts'), 'utf8')).toContain(
    'COUNTS: KVNamespace;',
  )

  // A rebuild swaps the handler, not the bindings: the count goes on.
  writeFileSync(endpoint, source.replace('greeting: platform.env.GREETING', '$&, rebuilt: true'))
  const rebuilt = await until(async () => {
    const r = (await count()) as { n: number; rebuilt?: boolean }
    return r.rebuilt ? r : undefined
  })
  expect(rebuilt.n).toBeGreaterThan(first.n + 1)

  // A wrangler.jsonc change starts new bindings; the KV data persists in .wrangler/state.
  writeFileSync(join(app, 'wrangler.jsonc'), config('hello'))
  const changed = await until(async () => {
    const r = await count()
    return r.greeting === 'hello' ? r : undefined
  })
  expect(changed.n).toBeGreaterThan(rebuilt.n)
  expect(existsSync(join(app, '.wrangler', 'state'))).toBe(true)

  // SIGTERM stops workerd and cleans up the dev session. (Miniflare's own exit hook may exit
  // first, with the conventional 143, after stopping workerd.)
  const pid = dev.pid
  dev.kill('SIGTERM')
  expect([0, 143]).toContain(await dev.exited)
  expect(existsSync(join(app, '.fyrqo', 'dev', String(pid)))).toBe(false)
  dev = undefined
}, 180_000)

test('fyrqo dev with src/worker.ts: a Durable Object, a queue consumer and a cron, under wrangler dev', async () => {
  if (!Bun.which('node')) throw new Error('This test needs Node.js on PATH (wrangler dev)')
  const app = appDir('dev-worker-app')
  cpSync(join(root, 'packages', 'create-fyrqo', 'template'), app, { recursive: true })
  writeFileSync(join(app, 'package.json'), '{"type":"module","private":true}')
  writeFileSync(
    join(app, 'fyrqo.config.ts'),
    `import { cloudflareAdapter } from 'fyrqo/adapters/cloudflare'
import { defineConfig } from 'fyrqo/config'

export default defineConfig({
  adapter: cloudflareAdapter(),
  portable: false,
  data: { kv: { driver: 'cloudflare-kv', binding: 'KV' } },
})
`,
  )
  writeFileSync(
    join(app, 'wrangler.jsonc'),
    JSON.stringify({
      name: 'dev-worker-app',
      kv_namespaces: [{ binding: 'KV', id: 'local' }],
      durable_objects: { bindings: [{ name: 'COUNTER', class_name: 'Counter' }] },
      migrations: [{ tag: 'v1', new_sqlite_classes: ['Counter'] }],
      queues: {
        producers: [{ binding: 'JOBS', queue: 'jobs' }],
        consumers: [{ queue: 'jobs', max_batch_timeout: 1 }],
      },
      triggers: { crons: ['0 3 * * *'] },
    }),
  )
  writeFileSync(
    join(app, 'src', 'worker.ts'),
    `import { DurableObject } from 'cloudflare:workers'
import { platformContext } from 'fyrqo/cloudflare'

export class Counter extends DurableObject {
  async add(by: number): Promise<number> {
    const n = ((await this.ctx.storage.get<number>('n')) ?? 0) + by
    await this.ctx.storage.put('n', n)
    return n
  }
}

export async function queue(batch: MessageBatch<{ id: number }>, env: Env): Promise<void> {
  const { kv } = platformContext(env)
  for (const m of batch.messages) {
    await kv.set('job', m.body.id)
    m.ack()
  }
}

export async function scheduled(controller: ScheduledController, env: Env): Promise<void> {
  await platformContext(env).kv.set('cron', controller.cron)
}
`,
  )
  mkdirSync(join(app, 'src', 'routes', 'api', 'state'), { recursive: true })
  writeFileSync(
    join(app, 'src', 'routes', 'api', 'state', '+server.ts'),
    `import type { RequestContext } from 'fyrqo'

export async function GET({ platform, kv }: RequestContext): Promise<Response> {
  const counter = platform.env.COUNTER.get(platform.env.COUNTER.idFromName('a'))
  return Response.json({ n: await counter.add(1), job: await kv.get('job'), cron: await kv.get('cron') })
}

export async function POST({ platform }: RequestContext): Promise<Response> {
  await platform.env.JOBS.send({ id: 42 })
  return new Response(null, { status: 202 })
}
`,
  )
  const port = 4996
  const logs: string[] = []
  dev = Bun.spawn(
    ['bun', join(root, 'packages', 'fyrqo', 'bin', 'fyrqo.ts'), 'dev', '--port', String(port)],
    { cwd: app, env: { ...process.env, ...quiet }, stdout: 'pipe', stderr: 'pipe' },
  )
  for (const stream of [dev.stdout, dev.stderr])
    void (async () => {
      const decoder = new TextDecoder()
      for await (const bytes of stream as ReadableStream<Uint8Array>)
        logs.push(decoder.decode(bytes, { stream: true }))
    })()
  const url = `http://localhost:${port}/api/state`
  const state = async (): Promise<{ n: number; job: number | null; cron: string | null }> => {
    const r = await fetch(url)
    if (r.status !== 200) throw new Error(`${r.status} ${await r.text()}`)
    return (await r.json()) as { n: number; job: number | null; cron: string | null }
  }
  const until = async <T>(check: () => Promise<T | undefined>): Promise<T> => {
    for (let i = 0; i < 600; i++) {
      const v = await check().catch(() => undefined)
      if (v !== undefined) return v
      await Bun.sleep(100)
    }
    throw new Error(`timed out:\n${logs.join('').slice(-3000)}`)
  }
  try {
    // The Durable Object runs in the platform Worker; the loader reaches it through the proxy.
    const first = await until(state)
    expect((await state()).n).toBe(first.n + 1)
    // A message sent from the app reaches \`queue\`, which writes through platformContext's ctx.kv.
    expect((await fetch(url, { method: 'POST' })).status).toBe(202)
    expect(await until(async () => (await state()).job ?? undefined)).toBe(42)
    // The cron, run on demand.
    const cron = await fetch(
      `http://localhost:${port}/_fyrqo/dev/scheduled?cron=${encodeURIComponent('0 3 * * *')}`,
      { method: 'POST' },
    )
    expect(cron.status).toBe(200)
    expect(await until(async () => (await state()).cron ?? undefined)).toBe('0 3 * * *')
    expect(logs.join('')).toContain(
      'src/worker.ts runs in wrangler dev (Counter, queue, scheduled)',
    )
    // Typegen read src/worker.ts: the stub has \`add\`.
    expect(readFileSync(join(app, '.fyrqo', 'types', 'cloudflare.d.ts'), 'utf8')).toContain(
      'DurableObjectNamespace<import(',
    )
  } finally {
    dev.kill('SIGTERM')
    await dev.exited
    dev = undefined
  }
  // The platform Worker went with it: nothing listens for it any more.
  const running = (): string =>
    Bun.spawnSync(['pgrep', '-f', join(app, '.fyrqo', 'dev')])
      .stdout.toString()
      .trim()
  for (let i = 0; i < 100 && running(); i++) await Bun.sleep(100)
  expect(running()).toBe('')
}, 240_000)
