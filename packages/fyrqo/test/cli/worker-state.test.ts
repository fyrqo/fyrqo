/** What an app keeps in one process's memory, read from its config and its sources. */
import { afterAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { channelFiles } from '../../src/cli/build.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { jobFiles } from '../../src/cli/jobs-build.ts'
import { perProcessState, trustProxyNote, workersKvNote } from '../../src/cli/worker-state.ts'
import { perProcessWarning } from '../../src/serve/workers.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

/** The config of an app with these files in `src`. */
const app = (config: object, files: Record<string, string> = {}) =>
  loadConfig(
    create({
      'fyrqo.config.ts': `export default ${JSON.stringify(config)}`,
      'src/routes/+page.tsx': 'export default () => <p>Hello</p>',
      ...Object.fromEntries(Object.entries(files).map(([f, text]) => [`src/${f}`, text])),
    }),
  )
/** The names for an app with `config` and these files in `src`. */
async function state(config: object, files: Record<string, string> = {}): Promise<string[]> {
  const loaded = await app(config, files)
  return perProcessState(loaded, channelFiles(loaded.channelsDir).length, jobFiles(loaded).length)
}

const shared = { data: { kv: { driver: 'sqlite', path: 'state.db' } } }
const POST = 'export const POST = () => new Response()'

describe('what one process keeps for itself', () => {
  test('an app that remembers nothing has nothing', async () => {
    expect(await state({})).toEqual([])
  })

  test('keys of repeated requests, limits and sessions, until `data.kv` is a file', async () => {
    const files = {
      'routes/orders/+server.ts': `export const idempotent = {}\n${POST}`,
      'routes/login/+server.ts': `export const rateLimit = { limit: 5, window: 60 }\n${POST}`,
    }
    const session = { app: { session: { store: 'kv' } } }
    expect(await state(session, files)).toEqual(['rateLimit', 'idempotency', 'sessions'])
    expect(await state({ ...session, ...shared }, files)).toEqual([])
    const said = {
      'lib/import.ts': '// Safe to run again: it is idempotent.\nexport const run = 1',
    }
    expect(await state({}, said)).toEqual([])
    // SQLite without a file is as private as memory.
    expect(await state({ ...session, data: { kv: { driver: 'sqlite' } } }, files)).toHaveLength(3)
  })

  test('what the path rules of the config turn on', async () => {
    const rules = {
      '/blog/**': { revalidate: 60 },
      '/api/**': { rateLimit: { limit: 9, window: 60 } },
    }
    expect(await state({ rules })).toEqual(['cache', 'rateLimit'])
  })

  test('`kv` by any way of writing it, and named stores', async () => {
    const page = (load: string) => ({ 'routes/a/+page.server.ts': `export const loader = ${load}` })
    expect(await state({}, page("(ctx) => ctx.kv.get('x')"))).toEqual(['kv'])
    expect(await state({}, page("({ kv }) => kv.get('x')"))).toEqual(['kv'])
    expect(await state({ data: { ...shared.data, kvs: { hot: { driver: 'memory' } } } })).toEqual([
      'kv',
    ])
    expect(await state({ data: { db: { driver: 'sqlite' } } }, page('({ db }) => db'))).toEqual([
      'db',
    ])
  })

  test('deliveries `verifyWebhook()` has seen', async () => {
    const hook = (options: string, name = 'verifyWebhook') => ({
      'lib/hooks.ts': `import { verifyWebhook${name === 'verifyWebhook' ? '' : ` as ${name}`} } from 'fyrqo/server'
export const received = (ctx: any, kv: any, more: any, own: any) => ${name}(ctx.request, 'secret'${options})`,
    })
    // Without a store, a shared `data.kv` changes nothing.
    expect(await state(shared, hook(''))).toEqual(['webhooks'])
    expect(await state(shared, hook(', { tolerance: 60 }', 'verify'))).toEqual(['webhooks'])
    expect(await state(shared, hook(', { store: ctx.kv }'))).toEqual([])
    expect(await state({}, hook(', { store: ctx.kv }'))).toEqual(['kv', 'webhooks'])
    // Turned off, a store of the app's own, and one that can't be read here.
    for (const options of [', { store: false }', ', { store: own }', ', { ...more }', ', more'])
      expect(await state(shared, hook(options))).toEqual([])
  })

  test('stores for everyone, channels and jobs, until something carries them to the others', async () => {
    const files = {
      'stores/flags.ts': `import { defineStore } from 'fyrqo/store'
export const flags = defineStore('flags', () => ({}), { scope: 'app', sync: true, handoff: false })`,
      'channels/chat.ts': 'export default {}',
      'jobs/mail.ts': 'export default {}',
    }
    const realtime = { realtime: { transports: ['websocket'] } }
    expect(await state(realtime, files)).toEqual(['stores', 'channels', 'jobs'])
    const hooks = "import { redis } from './redis.ts'\nexport const drivers = { pubsub: redis }"
    const database = { db: { driver: 'sqlite', path: 'app.db' } }
    const all = { ...realtime, jobs: { driver: 'database' }, data: database }
    expect(await state(all, { ...files, 'hooks.ts': hooks })).toEqual([])
    // Only a store that syncs is carried.
    const alone = { 'stores/flags.ts': files['stores/flags.ts'].replace(' sync: true,', '') }
    expect(await state(all, { ...files, ...alone, 'hooks.ts': hooks })).toEqual(['stores'])
    expect(await state({}, files)).toContain('sse')
  })

  test("the app's own `drivers` are its own matter", async () => {
    const files = { 'routes/orders/+server.ts': `export const idempotent = {}\n${POST}` }
    const own = (drivers: string) =>
      state({}, { ...files, 'hooks.ts': `import { store, make } from './own.ts'\n${drivers}` })
    expect(await own('export const drivers = { kv: store } satisfies Drivers')).toEqual([])
    expect(await own('export const drivers = make()')).toEqual([])
    expect(await own("export { drivers } from './own.ts'")).toEqual([])
    expect(await own('export const drivers = { db: store }')).toEqual(['idempotency'])
    expect(await own('export const handle = store')).toEqual(['idempotency'])
    const jobs = (drivers: string) =>
      state({}, { 'jobs/mail.ts': 'export default {}', 'hooks.ts': drivers })
    expect(await jobs('export const drivers = { db: store }')).toEqual(['jobs'])
    expect(await jobs('export const drivers = { queue: store }')).toEqual([])
  })
})

test('the start has words for every name', async () => {
  const names = await state(
    { app: { session: { store: 'kv' } }, data: { db: { driver: 'sqlite' } } },
    {
      'routes/orders/+server.ts': `export const idempotent = {}
export const rateLimit = { limit: 5, window: 60 }
export const revalidate = 60
export const GET = ({ db, kv }) => new Response()`,
      'lib/hooks.ts':
        "import { verifyWebhook } from 'fyrqo/server'\nexport const seen = (r) => verifyWebhook(r, 'x')",
      'stores/flags.ts':
        "import { defineStore } from 'fyrqo/store'\ndefineStore('flags', () => ({}), { scope: 'app' })",
      'channels/chat.ts': 'export default {}',
      'jobs/mail.ts': 'export default {}',
    },
  )
  expect(names).toHaveLength(11)
  const said = names.map((name) => perProcessWarning(2, [name]))
  expect(said.filter((text) => text === undefined)).toEqual([])
  const orders = perProcessWarning(4, ['idempotency', 'webhooks']) ?? ''
  expect(orders).toContain('idempotency keys')
  expect(orders).toContain('`store: ctx.kv` in `verifyWebhook()`')
  // One setting that shares several is named once.
  expect(orders.split("driver: 'sqlite'")).toHaveLength(2)
})

test('rate limits by an address that a visitor can write are told of, with where to read more', async () => {
  const limited = { 'routes/login/+server.ts': `export const rateLimit = { limit: 5 }\n${POST}` }
  const note = async (trustProxy: boolean | number, files: Record<string, string>) =>
    trustProxyNote(await app({ server: { trustProxy } }, files))
  const said = await note(true, limited)
  expect(said).toContain('Set the number of proxies')
  const [, page, heading] = /docs\/([\w-]+)#([\w-]+)$/.exec(said ?? '') ?? []
  const guide = readFileSync(join(import.meta.dir, `../../../../docs/guide/${page}.md`), 'utf8')
  expect(guide.toLowerCase()).toContain(`\n### ${heading?.replaceAll('-', ' ')}\n`)
  expect(await note(true, {})).toBeUndefined()
  expect(await note(1, limited)).toBeUndefined()
  expect(await note(false, limited)).toBeUndefined()
})

describe('what Workers KV cannot tell exactly', () => {
  const kv = { driver: 'cloudflare-kv', binding: 'KV' }
  const limited = { 'routes/login/+server.ts': `export const rateLimit = { limit: 5 }\n${POST}` }
  const paid = { 'routes/pay/+server.ts': `export const idempotent = {}\n${POST}` }
  const note = async (config: object, files: Record<string, string> = {}) =>
    workersKvNote(await app(config, files))

  test('is named, with where to read about a store that can', async () => {
    const both = await note({ data: { kv } }, { ...limited, ...paid })
    expect(both).toContain(
      '`rateLimit` can let more requests through than its limit, and a request',
    )
    expect(both).toContain('can run twice')
    expect(both).toContain('https://www.fyrqo.com/docs/cloudflare#exact-counts')
    const guide = readFileSync(
      join(import.meta.dir, '../../../../docs/guide/cloudflare.md'),
      'utf8',
    )
    expect(guide).toContain('\n### Exact counts\n')
    const rules = { '/api/**': { rateLimit: { limit: 9, window: 60 } } }
    expect(await note({ data: { kv }, rules })).toContain('`rateLimit`')
    const hook = `import { verifyWebhook } from 'fyrqo/server'
export const received = (ctx: any) => verifyWebhook(ctx.request, 'secret', { store: ctx.kv })`
    expect(await note({ data: { kv } }, { 'lib/hook.ts': hook })).toContain('a delivery twice')
  })

  test('nothing to say: another store, a driver of the app, or an app that counts nothing', async () => {
    expect(await note({ data: { kv } })).toBeUndefined()
    expect(
      await note({ data: { kv: { driver: 'sqlite', path: 'a.db' } } }, limited),
    ).toBeUndefined()
    const drivers = { 'hooks.ts': 'export const drivers = { kv: ({ env }) => env.KV }' }
    expect(await note({ data: { kv } }, { ...limited, ...drivers })).toBeUndefined()
  })
})
