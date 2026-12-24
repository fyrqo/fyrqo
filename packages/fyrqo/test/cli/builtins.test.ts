// The built-in plugins in the build (RFC 0031 §1): their options go where the old keys put them, the old keys warn
// once and lose to the plugin, and the server entry and the Rust crate get their code only when the app uses them.
import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { bunAdapter } from '../../src/adapters/bun/index.ts'
import { build } from '../../src/cli/build.ts'
import {
  apiDocs,
  health,
  idempotency,
  logs,
  metrics,
  openapi,
  profile,
  requestId,
  sessions,
  telemetry,
} from '../../src/cli/builtin-plugins.ts'
import {
  builtinFeatures,
  builtinsEntry,
  builtinUse,
  oldKeyFix,
  oldKeys,
  withBuiltins,
} from '../../src/cli/builtins.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { doctor } from '../../src/cli/doctor.ts'
import { cargoToml } from '../../src/cli/rust.ts'
import { workerCrate } from '../../src/cli/rust-worker.ts'
import {
  cache,
  compression,
  cors,
  etag,
  rateLimit,
  securityHeaders,
} from '../../src/server/builtin-plugins.ts'
import { definePlugin } from '../../src/server/plugins.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

/** Runs `fn` with `console.warn` caught; returns what it warned. */
function warnings(fn: () => unknown): string[] {
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    fn()
    return warn.mock.calls.map((c) => String(c[0]))
  } finally {
    warn.mockRestore()
  }
}

const ROUTE = "import { json } from 'fyrqo/server'\nexport const GET = () => json({ ok: true })\n"

describe('withBuiltins', () => {
  test("puts each built-in's options where its old key put them, and keeps the other plugins", () => {
    const mine = definePlugin({ name: 'mine' })
    const {
      config,
      plugins,
      oldKeys: uses,
    } = withBuiltins({}, [
      cors({ origins: ['https://a.example'] }),
      rateLimit({ '/login': { limit: 5, window: 60 } }),
      cache({ maxEntries: 9, cdn: { host: 'cloudflare' } }),
      compression({ minBytes: 2048 }),
      etag(),
      securityHeaders({ preset: 'strict' }),
      mine,
    ])
    expect(plugins).toEqual([mine])
    expect(uses).toEqual([])
    expect(config.backend?.cors).toEqual({ origins: ['https://a.example'] })
    expect(config.app?.rateLimit).toEqual({ '/login': { limit: 5, window: 60 } })
    expect(config.app?.cache).toEqual({ maxEntries: 9 })
    expect(config.app?.cdn).toEqual({ host: 'cloudflare' })
    expect(config.server?.compression).toEqual({ minBytes: 2048 })
    expect(config.app?.etag).toBe(true)
    expect(config.security).toEqual({ preset: 'strict' })
  })

  test('without built-ins the config is the one written', () => {
    const written = { app: { trailingSlash: 'never' as const } }
    expect(withBuiltins(written, []).config).toBe(written)
  })

  test('a built-in listed twice, or a value that takes its name with hooks, is an error', () => {
    expect(() => withBuiltins({}, [etag(), etag()])).toThrow(/etag\(\) plugin is listed twice/)
    const forged = { name: 'cors', options: {}, before: () => {} }
    expect(() => withBuiltins({}, [forged])).toThrow(
      /`cors` is a built-in plugin: make it with cors\(\) from fyrqo\/plugins .*nor add before/,
    )
    expect(() => withBuiltins({}, [{ name: 'etag' }])).toThrow(/`etag` is a built-in plugin/)
  })

  test('each old key warns once per start, naming the plugin and the line to write', () => {
    const written = {
      backend: { cors: { origins: ['https://o.example'] } },
      app: {
        rateLimit: { '/x': { limit: 1, window: 1 } },
        cdn: { host: 'vercel' as const },
        etag: true,
      },
      server: { compression: true },
      security: { frameOptions: 'DENY' as const },
    }
    const first = warnings(() => withBuiltins(written, []))
    expect(first).toEqual([
      '[fyrqo] `backend.cors` is the cors() plugin now (RFC 0031), and works until 1.0: write `plugins: [cors({"origins":["https://o.example"]})]` (import { cors } from \'fyrqo/plugins\') and remove `backend.cors`.',
      '[fyrqo] `app.rateLimit` is the rateLimit() plugin now (RFC 0031), and works until 1.0: write `plugins: [rateLimit({"/x":{"limit":1,"window":1}})]` (import { rateLimit } from \'fyrqo/plugins\') and remove `app.rateLimit`.',
      '[fyrqo] `app.cdn` is the cache() plugin now (RFC 0031), and works until 1.0: write `plugins: [cache({ cdn: {"host":"vercel"} })]` (import { cache } from \'fyrqo/plugins\') and remove `app.cdn`.',
      "[fyrqo] `server.compression` is the compression() plugin now (RFC 0031), and works until 1.0: write `plugins: [compression()]` (import { compression } from 'fyrqo/plugins') and remove `server.compression`.",
      "[fyrqo] `app.etag` is the etag() plugin now (RFC 0031), and works until 1.0: write `plugins: [etag()]` (import { etag } from 'fyrqo/plugins') and remove `app.etag`.",
      '[fyrqo] `security` is the securityHeaders() plugin now (RFC 0031), and works until 1.0: write `plugins: [securityHeaders({"frameOptions":"DENY"})]` (import { securityHeaders } from \'fyrqo/plugins\') and remove `security`.',
    ])
    // The old keys still do what they did: the config is unchanged.
    expect(withBuiltins(written, []).config).toBe(written)
    // A rebuild in the same process (dev) says nothing again.
    expect(warnings(() => withBuiltins(written, []))).toEqual([])
  })

  test('with both, the plugin wins, with a warning', () => {
    const written = { app: { etag: false, rateLimit: { '/old': { limit: 1, window: 1 } } } }
    let result: ReturnType<typeof withBuiltins> | undefined
    const said = warnings(() => {
      result = withBuiltins(written, [rateLimit({ '/new': { limit: 2, window: 2 } }), etag()])
    })
    expect(result?.config.app?.rateLimit).toEqual({ '/new': { limit: 2, window: 2 } })
    expect(result?.config.app?.etag).toBe(true)
    expect(said).toContain(
      '[fyrqo] `app.rateLimit` is the rateLimit() plugin now (RFC 0031), and works until 1.0: remove `app.rateLimit`: the rateLimit() plugin is listed, and its options are used.',
    )
    // `app.etag: false` is the default now: nothing to write instead.
    expect(oldKeyFix({ key: 'app.etag', plugin: 'etag', line: undefined, both: false })).toBe(
      'remove `app.etag`: it is off unless the etag() plugin is listed',
    )
    expect(oldKeys({ server: { compression: { enabled: false } } }, new Set())[0]?.line).toBe(
      undefined,
    )
  })
})

describe('in an app', () => {
  test('invalid CORS options name the plugin that supplied them', async () => {
    const dir = create({
      'fyrqo.config.ts': `export default { plugins: [{ name: 'cors', options: { origin: '*' } }] }`,
      'src/routes/api/x/+server.ts': ROUTE,
    })
    await expect(loadConfig(dir)).rejects.toThrow(/cors\(\) plugin/)
  })

  test('a non-list hook fails the build with a route and a correction', async () => {
    const dir = create({
      'src/routes/api/x/+server.ts': `${ROUTE}\nexport const before = () => {}`,
    })
    await expect(build(await loadConfig(dir), { env: {} })).rejects.toThrow(
      /api\/x.*before as an array/,
    )
  })

  test('loadConfig and fyrqo doctor: the plugin form resolves as the old key did, and doctor lists old keys', async () => {
    const pluginForm = create({
      'fyrqo.config.ts': `export default { plugins: [{ name: 'cors', options: { origins: ['https://a.example'] } }, { name: 'etag', options: {} }] }`,
      'src/routes/api/x/+server.ts': ROUTE,
    })
    const oldForm = create({
      'fyrqo.config.ts': `export default { backend: { cors: { origins: ['https://a.example'] } }, app: { etag: true } }`,
      'src/routes/api/x/+server.ts': ROUTE,
    })
    const a = await loadConfig(pluginForm)
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    const b = await loadConfig(oldForm).finally(() => warn.mockRestore())
    expect(a.app.cors).toEqual(b.app.cors)
    expect(a.app.etag).toBe(true)
    expect(a.plugins).toEqual([])
    expect(a.oldKeys).toBeUndefined()
    expect(b.oldKeys?.map((u) => u.key)).toEqual(['backend.cors', 'app.etag'])
    const found = await doctor(oldForm, '0.0.0', {})
    expect(found.filter((f) => f.message.includes('plugin now')).map((f) => f.fix)).toEqual([
      'write `plugins: [cors({"origins":["https://a.example"]})]` (import { cors } from \'fyrqo/plugins\') and remove `backend.cors`',
      "write `plugins: [etag()]` (import { etag } from 'fyrqo/plugins') and remove `app.etag`",
    ])
  })

  test('builtinUse: nothing unless listed, set, or named by a rule', async () => {
    const none = await loadConfig(create({ 'src/routes/api/x/+server.ts': ROUTE }))
    expect(Object.values(builtinUse(none)).some(Boolean)).toBe(false)
    expect(builtinsEntry(builtinUse(none))).toEqual({ imports: [], arg: '' })
    const ruled = await loadConfig(
      create({
        'src/routes/api/x/+server.ts': `${ROUTE}export const rules = { rateLimit: { limit: 1, window: 1 } }\n`,
      }),
    )
    expect(builtinUse(ruled)).toMatchObject({ rateLimit: true, cors: false })
    const paths = await loadConfig(
      create({
        'fyrqo.config.ts': `export default { rules: { '/api/*': { cors: { origins: ['*'] } } } }`,
        'src/routes/api/x/+server.ts': ROUTE,
      }),
    )
    expect(builtinUse(paths)).toMatchObject({ cors: true, rateLimit: false })
    // A channel answers the pages of the origins it trusts.
    const trusting = `export default { app: { trustedOrigins: ['https://app.example'] } }`
    for (const channels of [true, false]) {
      const config = await loadConfig(
        create({
          'fyrqo.config.ts': trusting,
          'src/routes/api/x/+server.ts': ROUTE,
          ...(channels ? { 'src/channels/chat.ts': 'export const join = () => {}\n' } : {}),
        }),
      )
      expect(builtinUse(config).cors).toBe(channels)
    }
  })

  test("the server entry and the Cargo manifests carry exactly the used built-ins' code", () => {
    const use = {
      cors: true,
      rateLimit: false,
      cache: true,
      compression: true,
      etag: false,
      securityHeaders: true,
    }
    expect(builtinsEntry(use)).toEqual({
      imports: ["import { corsCode, cdnCode, securityCode } from '@fyrqo/server'"],
      arg: ', builtins: { cors: corsCode, cache: cdnCode, securityHeaders: securityCode }',
    })
    const features = builtinFeatures(use)
    expect(features).toEqual({
      fyrqo: ['cors', 'cache', 'security-headers'],
      server: ['compression'],
    })
    const toml = cargoToml('app', '/c', [], ['tls'], features)
    const line = (name: string) => toml.split('\n').find((l) => l.startsWith(`${name} =`))
    expect(line('fyrqo')).toBe(
      'fyrqo = { path = "/c/fyrqo", default-features = false, features = ["cors","cache","security-headers"] }',
    )
    expect(line('fyrqo-server')).toBe(
      'fyrqo-server = { path = "/c/fyrqo-server", default-features = false, features = ["sqlite","compression","tls"] }',
    )
    const plain = cargoToml('app', undefined, [], [], { fyrqo: [], server: [] })
    expect(plain).toMatch(/^fyrqo = \{ version = "=[^"]+", default-features = false \}$/m)
    const worker = workerCrate('/c', [], { manifest: 'm', options: 'o' }, { builtins: features })
    expect(worker['Cargo.toml']).toContain(
      'fyrqo = { path = "/c/fyrqo", default-features = false, features = ["cors","cache","security-headers"] }',
    )
  })

  test('the build passes the listed built-ins to the handler and the server, and nothing else', async () => {
    const root = create({
      'fyrqo.config.ts': `export default { plugins: [{ name: 'etag', options: {} }, { name: 'compression', options: {} }] }`,
      'src/routes/api/x/+server.ts': ROUTE,
    })
    const config = await loadConfig(root, 'production')
    await build(config, { env: {} })
    const entry = readFileSync(join(config.workDir, 'generated', 'server-entry.js'), 'utf8')
    expect(entry).toContain("import { etagCode } from '@fyrqo/server'")
    expect(entry).toContain(', builtins: { etag: etagCode } })')
    expect(entry).toContain("export { compressor } from '@fyrqo/serve/compress'")
    expect(entry).not.toContain('corsCode')
    expect(entry).toContain('createAppHandler')
  }, 60_000)
})

describe('sessions, idempotency, documents and host plugins', () => {
  test('options survive resolution, state stays on the server and a stage can disable an endpoint', async () => {
    const plugins = [
      sessions({ store: 'kv' }),
      idempotency({ ttl: 150 }),
      openapi({ path: '/contract.json' }),
      apiDocs({ enabled: { dev: true }, path: '/reference' }),
      health({ path: '/alive' }),
      metrics(),
      telemetry({ sample: 0.25 }),
      profile({ dev: true }),
      logs({ redact: ['extra'] }),
      requestId({ header: 'x-id' }),
    ]
    const root = create({
      'fyrqo.config.ts': `export default ${JSON.stringify({ plugins })}`,
      'src/routes/api/x/+server.ts': ROUTE,
    })
    const config = await loadConfig(root, 'production')
    expect(config.plugins).toEqual([])
    expect(config.api).toMatchObject({ openapiPath: '/contract.json', docs: null })
    expect((await loadConfig(root, 'dev')).api.docs?.path).toBe('/reference')
    expect(config.server).toMatchObject({
      health: { path: '/alive' },
      metrics: {},
      telemetry: { sample: 0.25 },
      profile: { dev: true },
      logs: { redact: ['extra'] },
      requestId: { header: 'x-id' },
    })
    expect(config.app.session?.store).toBe('kv')
    expect(config.idempotency).toEqual({ ttl: 150 })
    const use = builtinUse(config)
    expect(builtinFeatures(use)).toEqual({
      fyrqo: ['sessions', 'idempotency', 'openapi'],
      server: ['health', 'metrics', 'profile', 'telemetry', 'logs', 'request-id'],
    })
    expect(builtinsEntry(use, config.idempotency?.ttl).arg).toContain('idempotencyTtl: 150')
    for (const ttl of [0, -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => withBuiltins({}, [idempotency({ ttl })])).toThrow('positive integer')
    }
    expect(
      builtinUse(
        await loadConfig(
          create({ 'src/routes/api/x/+server.ts': `${ROUTE}export const idempotent = {}` }),
        ),
      ).idempotency,
    ).toBe(true)
  })

  test('migration never logs collector credentials, document examples or session settings', () => {
    const old = {
      app: { session: { secretEnv: 'SECRET_KEY_NAME' } },
      api: { openapi: { info: { title: 'PRIVATE_API', version: 'v1' } } },
      server: { telemetry: { headers: { authorization: 'PRIVATE_CREDENTIAL' } } },
    }
    const text = warnings(() => withBuiltins(old, [])).join('\n')
    for (const key of ['app.session', 'api.openapi', 'server.telemetry'])
      expect(text).toContain(key)
    expect(text).not.toMatch(/SECRET_KEY_NAME|PRIVATE_API|PRIVATE_CREDENTIAL/)
    expect(oldKeys(old, new Set()).map(oldKeyFix).join('\n')).toContain('enabled: false')
    const result = withBuiltins(old, [
      sessions({ store: 'kv' }),
      telemetry({ sample: 0 }),
      openapi(),
    ])
    expect(result.config.app?.session).toEqual({ store: 'kv' })
    expect(result.config.server?.telemetry).toEqual({ sample: 0 })
    expect(result.config.api?.openapi).toEqual({ enabled: true })
  })

  test('the final host omits inactive code, keeping features that can run at any stage', async () => {
    const bundle = async (plugins: unknown[]) => {
      const root = create({
        'fyrqo.config.ts': `export default ${JSON.stringify({ plugins })}`,
        'src/routes/api/x/+server.ts': ROUTE,
      })
      const config = await loadConfig(root, 'production')
      await build(config, { env: {} })
      const { outDir } = config
      await bunAdapter().build({
        outDir,
        clientDir: join(outDir, 'client'),
        serverEntry: join(outDir, 'server', 'entry.js'),
        log: () => {},
      })
      return readFileSync(join(outDir, 'index.js'), 'utf8')
    }
    const none = await bundle([])
    const all = await bundle([
      sessions(),
      idempotency(),
      telemetry(),
      metrics(),
      profile({ dev: true }),
    ])
    for (const part of [
      'resourceSpans',
      'Profiler.start',
      'AES-GCM',
      'Idempotency-Key',
      'fyrqo_requests_total',
    ]) {
      expect(none.includes(part)).toBe(false)
      expect(all.includes(part)).toBe(true)
    }
    const exporter = await bundle([telemetry()])
    expect(exporter.includes('resourceSpans')).toBe(true)
    expect(exporter.includes('Profiler.start')).toBe(false)
  }, 60000)
})
