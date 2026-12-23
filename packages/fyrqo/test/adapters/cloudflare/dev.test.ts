import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type DevPlatformHandle,
  devExecutionContext,
  startDevPlatform,
} from '../../../src/adapters/cloudflare/dev.ts'
import {
  DEV_SCHEDULED_PATH,
  platformWorkerConfig,
  proxyConfig,
} from '../../../src/adapters/cloudflare/dev-worker.ts'
import { devVarsFiles } from '../../../src/adapters/cloudflare/types.ts'

const root = mkdtempSync(join(tmpdir(), 'fyrqo-cf-dev-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

test('waitUntil work is kept until settled, and a rejection is logged, not thrown', async () => {
  const { ctx, settle } = devExecutionContext()
  let done = false
  ctx.waitUntil(Bun.sleep(20).then(() => (done = true)))
  const error = console.error
  const logged: unknown[] = []
  console.error = (...args: unknown[]) => logged.push(args[0])
  try {
    ctx.waitUntil(Promise.reject(new Error('boom')))
    await settle()
  } finally {
    console.error = error
  }
  expect(done).toBe(true)
  expect(logged).toEqual(['[fyrqo] waitUntil:'])
})

test('no wrangler config: no bindings, and the config files are watched for one to appear', async () => {
  const handle = await startDevPlatform({ root, log: () => {} }, { persist: true })
  expect(handle?.platform).toEqual({})
  expect(handle?.files).toEqual([
    join(root, 'wrangler.json'),
    join(root, 'wrangler.jsonc'),
    join(root, 'wrangler.toml'),
    join(root, 'src', 'worker.ts'),
  ])
})

test('a config but no wrangler installed: one line saying so, and no bindings', async () => {
  writeFileSync(join(root, 'wrangler.jsonc'), '{ "name": "x", "kv_namespaces": [] }')
  const logs: string[] = []
  const handle = await startDevPlatform({ root, log: (m) => logs.push(m) }, { persist: true })
  await startDevPlatform({ root, log: (m) => logs.push(m) }, { persist: true })
  expect(handle?.platform).toEqual({})
  expect(handle?.files).toEqual([join(root, 'wrangler.jsonc'), join(root, 'src', 'worker.ts')])
  expect(logs).toEqual([
    'cloudflare: wrangler is not installed, so dev has no bindings (platform.env): `bun add -d wrangler @cloudflare/workers-types` (https://www.fyrqo.com/docs/cloudflare#setup)',
  ])
})

test('an unknown environment fails with the environments there are', async () => {
  writeFileSync(join(root, 'wrangler.jsonc'), '{ "name": "x", "env": { "staging": {} } }')
  await expect(
    startDevPlatform({ root, log: () => {} }, { env: 'prod', persist: true }),
  ).rejects.toThrow('no environment "prod" (env.prod); it has: staging')
})

test('the proxy config: Durable Objects and Workflows of src/worker.ts go through the platform Worker', () => {
  const exports = { classes: ['Counter', 'Import'], handlers: ['queue' as const] }
  expect(
    proxyConfig(
      {
        name: 'shop',
        kv_namespaces: [{ binding: 'KV', id: 'x' }],
        durable_objects: {
          bindings: [
            { name: 'COUNTER', class_name: 'Counter' },
            { name: 'OTHER', class_name: 'Room', script_name: 'rooms' },
          ],
        },
        workflows: [{ binding: 'IMPORT', name: 'import', class_name: 'Import' }],
        queues: { producers: [{ binding: 'JOBS', queue: 'jobs' }], consumers: [{ queue: 'jobs' }] },
        migrations: [{ tag: 'v1', new_sqlite_classes: ['Counter'] }],
      },
      exports,
      'shop',
    ),
  ).toEqual({
    name: 'shop-fyrqo-dev',
    kv_namespaces: [{ binding: 'KV', id: 'x' }],
    durable_objects: {
      bindings: [
        { name: 'COUNTER', class_name: 'Counter', script_name: 'shop' },
        { name: 'OTHER', class_name: 'Room', script_name: 'rooms' },
      ],
    },
    workflows: [{ binding: 'IMPORT', name: 'import', class_name: 'Import', script_name: 'shop' }],
    queues: { producers: [{ binding: 'JOBS', queue: 'jobs' }] },
  })
})

test('the platform Worker config: the settings and bindings of the app, without assets or routes', () => {
  const file = join(root, 'wrangler.jsonc')
  const config = platformWorkerConfig(
    {
      file,
      raw: {},
      config: {
        name: 'shop',
        routes: ['shop.example/*'],
        assets: { binding: 'FILES' },
        queues: { consumers: [{ queue: 'jobs' }] },
      },
      env: undefined,
      notes: [],
    },
    root,
  )
  expect(config.main).toBe('index.js')
  expect(config.name).toBe('shop')
  expect(config.routes).toBeUndefined()
  expect(config.assets).toBeUndefined()
  expect(config.queues).toEqual({ consumers: [{ queue: 'jobs' }] })
  expect(config.compatibility_flags).toContain('nodejs_compat')
})

test.skipIf(!Bun.which('node'))(
  'services: each one runs its own platform Worker, under its own name',
  async () => {
    const app = join(root, 'services')
    // In place of Wrangler: a dev server that answers with the name of the Worker it runs.
    const wrangler = join(app, 'node_modules', 'wrangler')
    mkdirSync(join(wrangler, 'bin'), { recursive: true })
    const files = {
      'package.json':
        '{ "name": "wrangler", "version": "4.0.0", "type": "module", "main": "index.js" }',
      'index.js':
        'export const getPlatformProxy = async () => ({ env: {}, cf: {}, dispose: async () => {} })',
      'bin/wrangler.js': `import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
const option = (name) => process.argv[process.argv.indexOf(name) + 1]
const { name } = JSON.parse(readFileSync(option('-c'), 'utf8'))
createServer((_, answer) => answer.end(name)).listen(Number(option('--port')), '127.0.0.1')
`,
    }
    for (const [file, text] of Object.entries(files)) writeFileSync(join(wrangler, file), text)
    writeFileSync(join(app, 'wrangler.jsonc'), '{ "name": "shop" }')
    mkdirSync(join(app, 'src'))
    writeFileSync(join(app, 'src', 'worker.ts'), 'export async function scheduled() {}\n')
    const start = (name: string) =>
      startDevPlatform(
        {
          root: app,
          service: { name, ownAdapter: false },
          sessionDir: join(app, name),
          log: () => {},
        },
        { persist: false },
      )
    const answer = async (handle: DevPlatformHandle | undefined) =>
      (await handle?.routes?.[DEV_SCHEDULED_PATH]?.(new Request('http://a.test/')))?.text()
    const web = await start('web')
    const api = await start('api')
    try {
      expect([await answer(web), await answer(api)]).toEqual(['shop-web', 'shop-api'])
    } finally {
      await web?.dispose()
      await api?.dispose()
    }
  },
)

test('devVarsFiles: the order Wrangler uses (.dev.vars alone, else the .env files)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-cf-vars-'))
  expect(devVarsFiles(dir, undefined)).toEqual([])
  writeFileSync(join(dir, '.env'), 'A=1')
  writeFileSync(join(dir, '.env.staging'), 'A=2')
  expect(devVarsFiles(dir, 'staging')).toEqual([join(dir, '.env'), join(dir, '.env.staging')])
  writeFileSync(join(dir, '.dev.vars'), 'A=3')
  expect(devVarsFiles(dir, 'staging')).toEqual([join(dir, '.dev.vars')])
  writeFileSync(join(dir, '.dev.vars.staging'), 'A=4')
  expect(devVarsFiles(dir, 'staging')).toEqual([join(dir, '.dev.vars.staging')])
  expect(devVarsFiles(dir, undefined)).toEqual([join(dir, '.dev.vars')])
})
