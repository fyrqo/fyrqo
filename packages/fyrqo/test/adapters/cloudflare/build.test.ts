import { afterAll, expect, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { CLOUDFLARE_COMPATIBILITY_DATE } from '#config/defaults'
import {
  type CloudflareAdapterOptions,
  cloudflareAdapter,
} from '../../../src/adapters/cloudflare/index.ts'

const dirs: string[] = []
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

/** A built app as `fyrqo build` hands it to adapters: client files and a server entry. */
function app(files: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-cf-build-'))
  dirs.push(root)
  const outDir = join(root, 'dist')
  const clientDir = join(outDir, 'client')
  mkdirSync(join(clientDir, '_fyrqo'), { recursive: true })
  writeFileSync(join(clientDir, 'favicon.svg'), '<svg/>')
  writeFileSync(join(clientDir, 'about.html'), '<p>about</p>')
  writeFileSync(join(clientDir, '_fyrqo', 'a.js'), '')
  const serverEntry = join(outDir, 'server', 'index.js')
  mkdirSync(join(outDir, 'server'), { recursive: true })
  writeFileSync(
    serverEntry,
    `export const routes = [{ pattern: '/' }, { pattern: '/blog/[slug]' }]
export const options = { data: { kv: { driver: 'cloudflare-kv', binding: 'KV' } } }
export async function handler(request, platform) {
  return new Response('env ' + JSON.stringify(platform?.env ?? null))
}
`,
  )
  writeFileSync(join(root, 'package.json'), '{ "name": "@acme/shop" }')
  for (const [f, text] of Object.entries(files)) writeFileSync(join(root, f), text)
  return { root, outDir, clientDir, serverEntry }
}

async function run(
  a: ReturnType<typeof app>,
  options: CloudflareAdapterOptions = {},
  extra: Record<string, unknown> = {},
): Promise<string[]> {
  const logs: string[] = []
  await cloudflareAdapter(options).build({
    ...a,
    prerendered: ['/about'],
    log: (m) => logs.push(m),
    ...extra,
  })
  return logs
}

/** Every file under `dir`, relative and sorted. */
function tree(dir: string): string[] {
  const out: string[] = []
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(d, e.name))
      else out.push(relative(dir, join(d, e.name)))
    }
  }
  walk(dir)
  return out.sort()
}

const json = (file: string): Record<string, unknown> => JSON.parse(readFileSync(file, 'utf8'))

test('Workers: wrangler.json, worker/ and assets/, and the deploy redirect', async () => {
  const a = app()
  const logs = await run(a)
  const out = join(a.outDir, 'cloudflare')
  expect(tree(out)).toEqual([
    'assets/_fyrqo/a.js',
    'assets/_headers',
    'assets/about.html',
    'assets/favicon.svg',
    'worker/index.js',
    'wrangler.json',
  ])
  expect(json(join(out, 'wrangler.json'))).toEqual({
    name: 'shop',
    main: 'worker/index.js',
    compatibility_date: CLOUDFLARE_COMPATIBILITY_DATE,
    compatibility_flags: ['nodejs_compat'],
    assets: {
      directory: 'assets',
      binding: 'ASSETS',
      run_worker_first: false,
      html_handling: 'drop-trailing-slash',
      not_found_handling: 'none',
    },
  })
  expect(json(join(a.root, '.wrangler', 'deploy', 'config.json'))).toEqual({
    configPath: '../../dist/cloudflare/wrangler.json',
  })
  expect(logs[0]).toBe('cloudflare: dist/cloudflare (Workers with static assets)')
  expect(logs).toContain(
    '  deploy: wrangler deploy (from the project root; it reads dist/cloudflare/wrangler.json)',
  )
  // The Worker passes env, ctx and cf on as `platform`.
  const worker = (await import(join(out, 'worker', 'index.js'))) as {
    default: { fetch: (r: Request, env: unknown, ctx: unknown) => Promise<Response> }
  }
  const res = await worker.default.fetch(new Request('https://x.dev/'), { A: 1 }, {})
  expect(await res.text()).toBe('env {"A":1}')
})

test("the app's wrangler.jsonc, flattened for one environment and merged", async () => {
  const a = app({
    'wrangler.jsonc': `// mine
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "shop",
  "compatibility_date": "2025-01-01",
  "kv_namespaces": [{ "binding": "KV", "id": "prod" }],
  "env": {
    "staging": {
      "kv_namespaces": [{ "binding": "KV", "id": "staging" }],
      "d1_databases": [{ "binding": "DB", "database_id": "s", "database_name": "m", "migrations_dir": "migrations" }],
    },
  },
}
`,
  })
  const logs = await run(a, { env: 'staging' })
  const config = json(join(a.outDir, 'cloudflare', 'wrangler.json'))
  expect(config.name).toBe('shop-staging')
  expect(config.compatibility_date).toBe(CLOUDFLARE_COMPATIBILITY_DATE)
  expect(config.kv_namespaces).toEqual([{ binding: 'KV', id: 'staging' }])
  expect(config.d1_databases).toEqual([
    { binding: 'DB', database_id: 's', database_name: 'm', migrations_dir: '../../migrations' },
  ])
  expect('env' in config || '$schema' in config).toBe(false)
  expect(logs[0]).toBe(
    'cloudflare: dist/cloudflare (Workers with static assets, from wrangler.jsonc env.staging)',
  )
  expect(logs).toContain(
    `  note: compatibility_date 2025-01-01 raised to ${CLOUDFLARE_COMPATIBILITY_DATE}, the date this Fyrqo release is tested at`,
  )
})

test('CLOUDFLARE_ENV picks the environment (fyrqo build --cf-env)', async () => {
  const a = app({
    'wrangler.json': '{ "name": "shop", "env": { "preview": { "vars": { "A": "p" } } } }',
  })
  process.env.CLOUDFLARE_ENV = 'preview'
  try {
    await run(a)
  } finally {
    delete process.env.CLOUDFLARE_ENV
  }
  expect(json(join(a.outDir, 'cloudflare', 'wrangler.json')).vars).toEqual({ A: 'p' })
})

test("runWorkerFirst: 'routes' writes the route globs", async () => {
  const a = app()
  await run(a, { runWorkerFirst: 'routes' })
  const assets = json(join(a.outDir, 'cloudflare', 'wrangler.json')).assets as Record<
    string,
    unknown
  >
  expect(assets.run_worker_first).toEqual(['/', '/blog/*'])
})

test('an app config that sets what Fyrqo owns fails the build, naming the key', async () => {
  const a = app({ 'wrangler.jsonc': '{ "name": "x", "main": "src/index.ts" }' })
  await expect(run(a)).rejects.toThrow('wrangler.jsonc: "main" is written by Fyrqo')
})

test("Pages: today's single directory, plus wrangler.json (not uploaded)", async () => {
  const a = app({ 'wrangler.toml': 'name = "shop"\n[vars]\nA = "1"\n' })
  const logs = await run(a, { target: 'pages', dir: 'pages' })
  const out = join(a.outDir, 'pages')
  expect(tree(out)).toEqual([
    '.assetsignore',
    '_fyrqo/a.js',
    '_headers',
    '_routes.json',
    '_worker.js',
    'about.html',
    'favicon.svg',
    'wrangler.json',
  ])
  expect(readFileSync(join(out, '.assetsignore'), 'utf8')).toContain('wrangler.json\n')
  expect(json(join(out, '_routes.json')).exclude).toEqual(['/_fyrqo/*', '/about', '/favicon.svg'])
  expect(json(join(out, 'wrangler.json'))).toEqual({
    name: 'shop',
    pages_build_output_dir: '.',
    compatibility_date: CLOUDFLARE_COMPATIBILITY_DATE,
    compatibility_flags: ['nodejs_compat'],
    vars: { A: '1' },
  })
  expect(json(join(a.root, '.wrangler', 'deploy', 'config.json'))).toEqual({
    configPath: '../../dist/pages/wrangler.json',
  })
  expect(logs[0]).toBe('cloudflare: dist/pages (Pages, from wrangler.toml)')
})

test('Rust runtime: the Wasm Worker goes in worker/, with the crate and src/worker.ts entries', async () => {
  const a = app({
    'wrangler.jsonc': JSON.stringify({
      name: 'shop',
      durable_objects: { bindings: [{ name: 'COUNTER', class_name: 'Counter' }] },
      triggers: { crons: ['0 3 * * *'] },
    }),
  })
  mkdirSync(join(a.root, 'src'))
  writeFileSync(
    join(a.root, 'src', 'worker.ts'),
    'export async function email() {}\nexport class Flow {}\n',
  )
  let given: { user?: { file: string; module: string; handlers: string[] } } | undefined
  await run(
    a,
    {},
    {
      backend: { runtime: 'rust' },
      rust: {
        worker: async (out: string, options?: typeof given) => {
          given = options
          mkdirSync(join(out, '_worker.js'), { recursive: true })
          writeFileSync(join(out, '_worker.js', 'index.js'), 'export default {}')
          writeFileSync(join(out, '_worker.js', 'index.wasm'), '')
          // The crate's #[durable_object] Counter and #[fyrqo::scheduled] satisfy the config.
          return { bytes: 0, classes: ['Counter'], handlers: ['scheduled'] }
        },
      },
    },
  )
  const out = join(a.outDir, 'cloudflare')
  expect(existsSync(join(out, '_worker.js'))).toBe(false)
  expect(tree(join(out, 'worker'))).toEqual(['index.js', 'index.wasm'])
  expect(given?.user?.file).toBe(join('src', 'worker.ts'))
  expect(given?.user?.handlers).toEqual(['email'])
  // The bundled module configures platformContext, then re-exports the file.
  const module = readFileSync(given?.user?.module ?? '', 'utf8')
  expect(module).toContain('configure(options)')
  expect(module).toContain(`export * from ${JSON.stringify(join(a.root, 'src', 'worker.ts'))}`)
})

test('src/worker.ts: its classes and handlers join the Worker, with platformContext', async () => {
  const runtime = join(
    import.meta.dir,
    '..',
    '..',
    '..',
    'src',
    'adapters',
    'cloudflare',
    'runtime.ts',
  )
  const a = app({
    'wrangler.jsonc': JSON.stringify({
      name: 'shop',
      kv_namespaces: [{ binding: 'KV', id: 'x' }],
      durable_objects: { bindings: [{ name: 'COUNTER', class_name: 'Counter' }] },
      queues: { consumers: [{ queue: 'jobs' }] },
    }),
  })
  mkdirSync(join(a.root, 'src'))
  writeFileSync(
    join(a.root, 'src', 'worker.ts'),
    `import { platformContext } from ${JSON.stringify(runtime)}
export class Counter {}
export async function queue(batch: { messages: { body: string }[] }, env: Record<string, unknown>) {
  const { kv } = platformContext(env)
  for (const m of batch.messages) await kv.set('last', m.body)
}
`,
  )
  await run(a)
  const worker = (await import(join(a.outDir, 'cloudflare', 'worker', 'index.js'))) as {
    Counter: unknown
    default: { queue: (b: unknown, env: unknown) => Promise<void> }
  }
  expect(typeof worker.Counter).toBe('function')
  const put: [string, string][] = []
  const KV = { put: async (k: string, v: string) => void put.push([k, v]) }
  await worker.default.queue({ messages: [{ body: 'job-1' }] }, { KV })
  // The app's data options (kv on the KV binding) reached platformContext through the entry.
  expect(put).toEqual([['last', '"job-1"']])
})

test('src/worker.ts: config checks, and cloudflare:* imports left to the platform', async () => {
  const a = app({ 'wrangler.json': '{ "name": "x", "triggers": { "crons": ["* * * * *"] } }' })
  mkdirSync(join(a.root, 'src'))
  writeFileSync(
    join(a.root, 'src', 'worker.ts'),
    "import { DurableObject } from 'cloudflare:workers'\nexport class Counter extends DurableObject {}\n",
  )
  await expect(run(a)).rejects.toThrow(
    'triggers.crons is set, but src/worker.ts has no `scheduled`',
  )
  writeFileSync(join(a.root, 'wrangler.json'), '{ "name": "x" }')
  await run(a)
  const code = readFileSync(join(a.outDir, 'cloudflare', 'worker', 'index.js'), 'utf8')
  expect(code).toContain('cloudflare:workers')
  await expect(run(a, { target: 'pages' })).rejects.toThrow("needs target 'workers'")
})

test('channels: the FyrqoChannels Durable Object, its binding and its declaration', async () => {
  const a = app({ 'wrangler.jsonc': '{ "name": "shop" }' })
  writeFileSync(
    a.serverEntry,
    `${readFileSync(a.serverEntry, 'utf8')}export const channels = { chat: { async join() {} } }\n`,
  )
  await run(a)
  const config = json(join(a.outDir, 'cloudflare', 'wrangler.json'))
  expect(config.durable_objects).toEqual({
    bindings: [{ name: 'FYRQO_CHANNELS', class_name: 'FyrqoChannels' }],
  })
  expect(config.exports).toEqual({ FyrqoChannels: { type: 'durable-object', storage: 'sqlite' } })
  const worker = (await import(join(a.outDir, 'cloudflare', 'worker', 'index.js'))) as {
    FyrqoChannels: unknown
  }
  expect(typeof worker.FyrqoChannels).toBe('function')

  // An app on `migrations` gets one more; `realtime: 'isolate'` adds nothing.
  writeFileSync(
    join(a.root, 'wrangler.jsonc'),
    '{ "name": "shop", "migrations": [{ "tag": "v1", "new_sqlite_classes": ["Counter"] }], "durable_objects": { "bindings": [{ "name": "C", "class_name": "Counter", "script_name": "other" }] } }',
  )
  const logs = await run(a)
  const migrated = json(join(a.outDir, 'cloudflare', 'wrangler.json'))
  expect(migrated.migrations).toEqual([
    { tag: 'v1', new_sqlite_classes: ['Counter'] },
    { tag: 'fyrqo-channels-v1', new_sqlite_classes: ['FyrqoChannels'] },
  ])
  expect(migrated.exports).toBeUndefined()
  expect(logs.some((l) => l.includes('fyrqo-channels-v1'))).toBe(true)
  await run(a, { realtime: 'isolate' })
  const isolate = json(join(a.outDir, 'cloudflare', 'wrangler.json'))
  expect(JSON.stringify(isolate)).not.toContain('FyrqoChannels')
})

test('`worker` names the Worker module: built from there, named in messages, and kept out of browser code', async () => {
  const a = app({ 'wrangler.json': '{ "name": "x", "triggers": { "crons": ["* * * * *"] } }' })
  mkdirSync(join(a.root, 'src', 'cf'), { recursive: true })
  // A `src/worker.ts` that is not the Worker module any more: an ordinary file.
  writeFileSync(join(a.root, 'src', 'worker.ts'), 'export class Ignored {}\n')
  writeFileSync(join(a.root, 'src', 'cf', 'entry.ts'), 'export class Counter {}\n')
  const options = { worker: 'cf/entry.ts' }
  await expect(run(a, options)).rejects.toThrow(
    `triggers.crons is set, but ${join('src', 'cf', 'entry.ts')} has no \`scheduled\``,
  )
  writeFileSync(
    join(a.root, 'src', 'cf', 'entry.ts'),
    'export class Counter {}\nexport async function scheduled() {}\n',
  )
  await run(a, options)
  const worker = (await import(join(a.outDir, 'cloudflare', 'worker', 'index.js'))) as {
    Counter?: unknown
    Ignored?: unknown
    default: { scheduled?: unknown }
  }
  expect(typeof worker.Counter).toBe('function')
  expect(typeof worker.default.scheduled).toBe('function')
  expect(worker.Ignored).toBeUndefined()
  // What `fyrqo build` guards against imports from islands.
  expect(cloudflareAdapter(options).serverOnly).toEqual(['cf/entry.ts'])
  expect(cloudflareAdapter().serverOnly).toEqual(['worker.ts'])
})

test('`maxGzip` reaches the Rust Worker build, on Workers and on Pages', async () => {
  const given: (number | undefined)[] = []
  const rust = {
    backend: { runtime: 'rust' },
    rust: {
      worker: async (out: string, options?: { maxGzip?: number }) => {
        given.push(options?.maxGzip)
        mkdirSync(join(out, '_worker.js'), { recursive: true })
        writeFileSync(join(out, '_worker.js', 'index.js'), 'export default {}')
        return { bytes: 0, classes: [], handlers: [] }
      },
    },
  }
  await run(app(), { maxGzip: 10 * 1024 * 1024 }, rust)
  await run(app(), { maxGzip: 10 * 1024 * 1024, target: 'pages' }, rust)
  await run(app(), {}, rust)
  expect(given).toEqual([10 * 1024 * 1024, 10 * 1024 * 1024, undefined])
})
