import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkAdapter, defineConfig, loadConfig, resolveBackend } from '../../src/cli/config.ts'
import { buildApp, linkFyrqo, projects } from './fixtures/app.ts'

afterEach(() => {
  delete process.env.FYRQO_RUNTIME
})

describe('runtime', () => {
  test('default: ts', () => {
    expect(resolveBackend(undefined)).toEqual({ runtime: 'ts' })
  })
  test('config, then env, then flags win', () => {
    const backend = { runtime: 'rust' as const }
    expect(resolveBackend(backend)).toEqual({ runtime: 'rust' })
    process.env.FYRQO_RUNTIME = 'ts'
    expect(resolveBackend(backend)).toEqual({ runtime: 'ts' })
    expect(resolveBackend(backend, { runtime: 'rust' })).toEqual({ runtime: 'rust' })
  })
  test('bad values fail with the source named', () => {
    process.env.FYRQO_RUNTIME = 'go'
    expect(() => resolveBackend(undefined)).toThrow('Invalid FYRQO_RUNTIME "go"')
  })
  test('adapters declare the runtimes they deploy', () => {
    const tsOnly = { name: 'fyrqo/adapters/node', build: async () => {} }
    expect(() => checkAdapter(tsOnly, 'ts')).not.toThrow()
    expect(() => checkAdapter(tsOnly, 'rust')).toThrow('cannot deploy the rust runtime')
    expect(() => checkAdapter({ ...tsOnly, runtimes: ['ts', 'rust'] }, 'rust')).not.toThrow()
    expect(() => checkAdapter(undefined, 'rust')).not.toThrow()
    const rustOnly = {
      name: 'fyrqo/adapters/rust',
      runtimes: ['rust' as const],
      build: async () => {},
    }
    expect(() => checkAdapter(rustOnly, 'ts')).toThrow('Pick an adapter for the TS runtime')
  })
})

test('defineConfig returns the config as given (it only adds types)', () => {
  const config = { backend: { routes: { include: ['/api'] } } }
  expect(defineConfig(config)).toBe(config)
})

describe('loadConfig', () => {
  test('TS can opt into Rust checks, Rust always checks portability', async () => {
    const app = project('export default {}')
    expect((await loadConfig(app)).portable).toBe(false)
    expect((await loadConfig(app, 'production', { runtime: 'rust' })).portable).toBe(true)
    expect((await loadConfig(project('export default { portable: true }'))).portable).toBe(true)
  })
  const dirs: string[] = []
  const project = (config: string): string => {
    const dir = mkdtempSync(join(tmpdir(), 'fyrqo-config-'))
    dirs.push(dir)
    writeFileSync(join(dir, 'fyrqo.config.ts'), config)
    return dir
  }
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  test('fills every default and passes the route lists and cors to the app', async () => {
    const root = project(
      `export default { backend: { routes: { include: ['/api', { path: '/', exact: true }] }, cors: { origins: ['https://a.dev'] } } }`,
    )
    const c = await loadConfig(root, 'production')
    const routes = {
      include: [
        { path: '/api', exact: false },
        { path: '/', exact: true },
      ],
    }
    expect(c.backend).toEqual({
      runtime: 'ts',
      routes,
      crate: 'server',
      javascript: 'beside',
      processes: 'auto',
      cors: { origins: ['https://a.dev'] },
    })
    expect(c.app.routes).toEqual(routes)
    expect(c.app.cors).toEqual({ origins: ['https://a.dev'] })
    expect(c.port).toBe(3977)
    expect(c.portAttempts).toBe(20)
    expect(c.inlineCssLimit).toBe(14_000)
    expect(c.budgets).toEqual({ clientJs: 30, css: 20 })
    expect(c.outDir).toBe(join(root, 'dist'))
  })
  test('api.security, api.defaultSecurity and api.version reach the app as the runtimes enforce them', async () => {
    const root = project(
      `export default {
        api: {
          base: '/api',
          openapi: { security: { basic: { type: 'http', scheme: 'basic' }, bearer: { type: 'http', scheme: 'basic' } } },
          security: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'A token' }, key: { type: 'apiKey', in: 'cookie', name: 'sid' } },
          defaultSecurity: ['bearer'],
          version: { header: 'Api-Version', default: '2' },
        },
      }`,
    )
    const c = await loadConfig(root)
    // What the runtimes need of each scheme; api.security wins over api.openapi.security.
    expect(c.app.api).toEqual({
      security: {
        basic: { type: 'http', scheme: 'basic' },
        bearer: { type: 'http', scheme: 'bearer' },
        key: { type: 'apiKey', in: 'cookie', name: 'sid' },
      },
      defaultSecurity: ['bearer'],
      // Below api.base, `path` defaulting to /v{version}.
      version: { header: 'Api-Version', prefix: '/api', segment: 'v{version}', default: '2' },
    })
    const documented = project(
      `export default { api: { security: { b: { type: 'http', scheme: 'bearer' } }, securityCheck: 'document' } }`,
    )
    expect((await loadConfig(documented)).app.api).toEqual({
      security: { b: { type: 'http', scheme: 'bearer' } },
      securityCheck: 'document',
    })
    const dated = project(
      `export default { api: { version: { header: 'X-Version', path: '/{version}' } } }`,
    )
    expect((await loadConfig(dated)).app.api).toEqual({
      version: { header: 'X-Version', prefix: '', segment: '{version}' },
    })
    expect((await loadConfig(project('export default {}'))).app.api).toBeUndefined()
    // The document says it as `x-fyrqo-version`, for the reference page: the full path, under api.base.
    const shown = project(
      `export default { api: { base: '/api', openapi: { enabled: true, info: { title: 'T', version: '1' } }, version: { header: 'Api-Version', default: '2' } } }`,
    )
    expect((await loadConfig(shown)).api.document?.version).toEqual({
      header: 'Api-Version',
      path: '/api/v{version}',
      default: '2',
    })
  })
  test('api: what no request could pass, or every request would fail on, is an error', async () => {
    const fails = (api: string) => loadConfig(project(`export default { api: ${api} }`))
    await expect(fails(`{ defaultSecurity: ['nope'] }`)).rejects.toThrow(
      'api.defaultSecurity names schemes api.security does not declare: nope',
    )
    await expect(
      fails(`{ security: { k: { type: 'apiKey', in: 'header', name: 'X Key' } } }`),
    ).rejects.toThrow('an apiKey scheme needs a `name`')
    await expect(fails(`{ security: { k: { type: 'apiKey', in: 'query' } } }`)).rejects.toThrow(
      'an apiKey scheme needs a `name`',
    )
    await expect(fails(`{ version: { header: 'Api Version' } }`)).rejects.toThrow(
      'api.version.header must be a header name',
    )
    for (const path of ['v{version}', '/v', '/{version}/x', '/{version}/{version}'])
      await expect(fails(`{ version: { header: 'V', path: '${path}' } }`)).rejects.toThrow(
        'api.version.path must start with /',
      )
  })
  test('`backend.mode` is gone: the error names what replaces it', async () => {
    const root = project(`export default { backend: { mode: 'api' } }`)
    await expect(loadConfig(root)).rejects.toThrow(
      '`backend.mode` is gone. List what this build serves in `backend.routes`',
    )
  })
  test('`app.isr` is gone, and `app.cache` is the options object: the errors name the new keys', async () => {
    const isr = project(`export default { app: { isr: { serveStale: false } } }`)
    await expect(loadConfig(isr)).rejects.toThrow('`isr.serveStale: false` is `stale: false`')
    const store = project(`export default { app: { cache: { get() {}, set() {}, delete() {} } } }`)
    await expect(loadConfig(store)).rejects.toThrow('pass your CacheStore as `app.cache.store`')
    const ok = project(
      `export default { app: { revalidate: { stale: false }, cache: { maxEntries: 9, store: { driver: 'memory' } } } }`,
    )
    expect((await loadConfig(ok)).app.cache?.maxEntries).toBe(9)
  })
  test('a SessionStore object in the config is refused: as JSON it would put sessions in the cookie', async () => {
    const store = project(
      `export default { app: { session: { store: { get() {}, set() {}, delete() {} } } } }`,
    )
    await expect(loadConfig(store)).rejects.toThrow('createApp(manifest, { ...options, session:')
    const named = project(`export default { app: { session: { store: 'kv' } } }`)
    expect((await loadConfig(named)).app.session?.store).toBe('kv')
  })

  test('a driver object in `data` is refused with where it goes; named stores keep their options', async () => {
    const db = project(`export default { data: { db: { query() {}, run() {} } } }`)
    await expect(loadConfig(db)).rejects.toThrow(
      '`data.db` is a driver object. The options reach the built server as JSON, where it would lose its methods: export it from src/hooks.ts instead, `export const drivers = { db: … } satisfies Drivers`',
    )
    const inDriver = project(
      `class Pg { query() {} }\nexport default { data: { dbs: { reports: { driver: new Pg() } } } }`,
    )
    await expect(loadConfig(inDriver)).rejects.toThrow('`data.dbs.reports` is a driver object.')
    await expect(
      loadConfig(project(`export default { data: { kv: () => ({}) } }`)),
    ).rejects.toThrow('`data.kv` is a driver object.')
    const queue = project(`export default { jobs: { driver: { push() {}, claim() {} } } }`)
    await expect(loadConfig(queue)).rejects.toThrow(
      '`jobs.driver` is a driver object. The options reach the built server as JSON, where it would lose its methods: export it from src/hooks.ts instead, `export const drivers = { queue: … } satisfies Drivers`',
    )
    const ok = project(
      `export default { data: { kvs: { cache: { driver: 'sqlite', path: 'cache.db' } }, dbs: { a: { driver: 'sqlite', path: ':memory:' } } } }`,
    )
    const data = (await loadConfig(ok)).app.data
    expect(data?.kvs?.cache).toEqual({ driver: 'sqlite', path: 'cache.db' })
    expect(data?.dbs?.a).toEqual({ driver: 'sqlite', path: ':memory:' })
  })
  test('an outDir the build would empty with the project in it is refused', async () => {
    for (const [outDir, why] of [
      ['.', 'is the project folder or contains it'],
      ['..', 'is the project folder or contains it'],
      ['src', 'overlaps srcDir'],
      ['src/out', 'overlaps srcDir'],
      ['public', 'overlaps publicDir'],
    ] as const) {
      const root = project(`export default { outDir: ${JSON.stringify(outDir)} }`)
      await expect(loadConfig(root)).rejects.toThrow(`outDir "${outDir}" ${why}`)
    }
    const root = project(`export default { outDir: 'build/web', srcDir: 'app' }`)
    expect((await loadConfig(root)).outDir).toBe(join(root, 'build/web'))
    // srcDir inside outDir would be emptied as well.
    await expect(
      loadConfig(project(`export default { outDir: 'out', srcDir: 'out/src' }`)),
    ).rejects.toThrow('overlaps srcDir')
  })
  test('unknown or mistyped options fail at startup', async () => {
    const root = project(`export default { outdir: 'x', budgets: { css: '20' } }`)
    await expect(loadConfig(root)).rejects.toThrow(
      /outdir: unknown option \(did you mean "outDir"\?\)[\s\S]*budgets\.css: expected number/,
    )
  })
  test('bounds and intervals take whole numbers from their least value', async () => {
    const set = {
      app: { deferMaxTasks: 0 },
      server: {
        reserveInterval: 250,
        retryAfter: 0,
        restartDelay: 0,
        profile: { cpuMaxSeconds: 120 },
        telemetry: { batch: 64, queue: 256, stopTimeout: 0 },
        tls: { altSvcMaxAge: 3600 },
      },
      security: { reportMaxEntries: 50 },
    }
    const c = await loadConfig(project(`export default ${JSON.stringify(set)}`))
    expect(c.server).toEqual(set.server)
    expect(c.app.deferMaxTasks).toBe(0)
    const bad = {
      app: { deferMaxTasks: -1 },
      server: {
        reserveInterval: 0,
        retryAfter: 1.5,
        profile: { cpuMaxSeconds: 0 },
        telemetry: { batch: 0, queue: 0.5, stopTimeout: -1 },
        tls: { altSvcMaxAge: -1 },
      },
      security: { reportMaxEntries: 0 },
    }
    const error = await loadConfig(project(`export default ${JSON.stringify(bad)}`)).then(
      () => '',
      (e: unknown) => String(e),
    )
    for (const line of [
      'app.deferMaxTasks: expected a whole number of at least 0, got -1',
      'server.reserveInterval: expected a whole number of at least 1, got 0',
      'server.retryAfter: expected a whole number of at least 0, got 1.5',
      'server.profile.cpuMaxSeconds: expected a whole number of at least 1, got 0',
      'server.telemetry.batch: expected a whole number of at least 1, got 0',
      'server.telemetry.queue: expected a whole number of at least 1, got 0.5',
      'server.telemetry.stopTimeout: expected a whole number of at least 0, got -1',
      'server.tls.altSvcMaxAge: expected a whole number of at least 0, got -1',
      'security.reportMaxEntries: expected a whole number of at least 1, got 0',
    ])
      expect(error).toContain(line)
  })
  test('a number that the built server would not get is refused: its options are JSON', async () => {
    const error = await loadConfig(
      project(`export default {
        server: { limits: { bodyBytes: Infinity, requestTimeout: Number('30s') }, workers: Infinity },
        realtime: { maxMessageBytes: 1024 * 1024 },
      }`),
    ).then(
      () => '',
      (e: unknown) => String(e),
    )
    expect(error).toContain(
      'server.limits.bodyBytes: expected a number that JSON can hold, got Infinity',
    )
    expect(error).toContain(
      'server.limits.requestTimeout: expected a number that JSON can hold, got NaN',
    )
    expect(error).toMatch(/server\.workers: expected .*, got Infinity/)
    expect(error).not.toContain('maxMessageBytes')
  })
  test('routes: types and id checks for the CLI, invalidSearch for both runtimes', async () => {
    const plain = await loadConfig(project('export default {}'))
    expect(plain.routes).toEqual({ types: true, checkIds: 'error' })
    expect(plain.app.invalidSearch).toBeUndefined()
    const set = await loadConfig(
      project(`export default { routes: { types: false, checkIds: false, invalidSearch: '400' } }`),
    )
    expect(set.routes).toEqual({ types: false, checkIds: false })
    expect(set.app.invalidSearch).toBe('400')
    await expect(
      loadConfig(project(`export default { routes: { checkIds: 'loud' } }`)),
    ).rejects.toThrow(/routes\.checkIds/)
  })
  test('a missing config file means every default', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fyrqo-config-'))
    dirs.push(dir)
    const c = await loadConfig(dir)
    expect(c.backend.routes).toBeUndefined()
    expect(c.backend.cors).toBe(false)
  })
})

test('portable: false cannot build for Rust', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { loadConfig } = await import('../../src/cli/config.ts')
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-portable-'))
  try {
    writeFileSync(join(dir, 'fyrqo.config.ts'), 'export default { portable: false }')
    expect((await loadConfig(dir)).portable).toBe(false)
    await expect(loadConfig(dir, 'production', { runtime: 'rust' })).rejects.toThrow(
      'TS runtime only',
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the options table in the docs matches the config schema', async () => {
  const { readFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { withOptions } = await import('../../src/cli/config-docs.ts')
  const file = join(import.meta.dir, '..', '..', '..', '..', 'docs', 'guide', 'config.md')
  const md = readFileSync(file, 'utf8')
  // Stale: run `bun scripts/gen-config-docs.ts`.
  expect(withOptions(md)).toBe(md)
})

test('every option has a row in the docs table, with a description', async () => {
  const { optionsTable } = await import('../../src/cli/config-docs.ts')
  const rows = optionsTable()
    .split('\n')
    .slice(2)
    .map((row) => row.split(' | '))
  // Options inside `true | { … }` forms too (they had no rows once).
  const names = rows.map((cells) => cells[0])
  for (const option of [
    'og.dir',
    'icon.prefix',
    'pwa.offline.cachePrefix',
    'app.navigation.prefetch',
    'app.navigation.prefetchMaxEntries',
    'navigation.prefetchMaxBytes',
    'i18n.ai.provider.command',
    'i18n.ai.provider.endpoint',
    'i18n.ai.provider.tokenEnv',
  ])
    expect(names).toContain(`| \`${option}\``)
  expect(rows.filter((cells) => (cells.at(-1) ?? '').replaceAll('|', '').trim() === '')).toEqual([])
})

test('loading settings fail at build time, including invalid observer margins', async () => {
  for (const [input, key] of [
    ["app:{islands:{visibleMargin:'2em'}}", 'visibleMargin'],
    ["app:{islands:{visibleMargin:'1px 2px 3px 4px 5px'}}", 'visibleMargin'],
    ['app:{islands:{idleTimeout:-1}}', 'idleTimeout'],
    ['app:{islands:{idleFallback:-1}}', 'idleFallback'],
    ['app:{islands:{sharedPreloadBytes:-1}}', 'sharedPreloadBytes'],
    ['app:{islands:{sharedPreloadBytes:0.5}}', 'sharedPreloadBytes'],
    ['app:{islands:{sharedPreloadBytes:1e50}}', 'sharedPreloadBytes'],
    ["app:{islands:{lifecycle:'true'}}", 'lifecycle'],
    ["css:{split:'group'}", 'css.split'],
    ["css:{split:'layout',shared:0}", ''],
    ['css:{shared:1.1}', 'css.shared'],
    ['budgets:{clientJs:-2}', 'clientJs'],
    ["app:{islands:{visibleMargin:'-1px 0% .5px 20%'}}", ''],
  ]) {
    const root = mkdtempSync(join(tmpdir(), 'loading-'))
    try {
      writeFileSync(join(root, 'fyrqo.config.ts'), `export default {${input}}`)
      if (key) await expect(loadConfig(root)).rejects.toThrow(key)
      else await loadConfig(root)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
})

describe('a path with letters outside ASCII is the address of the route with that name', () => {
  const { create, remove } = projects()
  afterEach(remove)
  const page = 'export default function Page() { return <h1>Page</h1> }\n'

  test('in every option by path, in either spelling', async () => {
    const root = create({
      'fyrqo.config.ts': `import { rateLimit } from 'fyrqo/plugins'
export default {
  headers: { '/über-uns': { 'X-About': '1' } },
  rules: { '/%c3%bcber-uns': { cache: 'public, max-age=7' } },
  plugins: [rateLimit({ '/über-uns/größe': { limit: 1, window: 60 } })],
  backend: { routes: { exclude: ['/privé', { path: '/a b', exact: true }] } },
}
`,
      'src/routes/über-uns/+page.tsx': page,
      'src/routes/über-uns/größe/+page.tsx': page,
      'src/routes/privé/+page.tsx': page,
      'src/routes/a b/+page.tsx': page,
    })
    const { serverEntry } = await buildApp(linkFyrqo(root))
    const { handler } = await import(serverEntry)
    const ask = (path: string): Promise<Response> =>
      handler(new Request(`http://localhost${path}`), { clientAddress: '192.0.2.1' })
    const about = await ask('/über-uns')
    expect(about.headers.get('x-about')).toBe('1')
    expect(about.headers.get('cache-control')).toBe('public, max-age=7')
    const size = [await ask('/über-uns/größe'), await ask('/%c3%bcber-uns/gr%C3%B6%C3%9Fe')]
    expect(size.map((r) => r.status)).toEqual([200, 429])
    expect((await ask('/privé')).status).toBe(404)
    expect((await ask('/a%20b')).status).toBe(404)
  })

  test('the languages of a page, and a path in two spellings', async () => {
    const config = (text: string) =>
      loadConfig(create({ 'fyrqo.config.ts': `export default ${text}` }))
    const { i18n } = await config(
      `{ i18n: { source: 'de', locales: ['de', 'en'], pages: { '/über-uns': { locales: ['de'] } }, unlocalized: ['/größe'] } }`,
    )
    expect(Object.keys(i18n?.pages ?? {})).toEqual(['/%C3%BCber-uns'])
    expect(i18n?.unlocalized).toEqual(['/gr%C3%B6%C3%9Fe'])
    await expect(config(`{ headers: { '/ü': {}, '/%C3%BC': {} } }`)).rejects.toThrow(
      '[fyrqo] headers: `/%C3%BC` is there in two spellings.',
    )
  })

  test('`app.site` is the address of the languages and the pictures too, unless they have one (RFC 0054)', async () => {
    const config = (text: string) =>
      loadConfig(create({ 'fyrqo.config.ts': `export default ${text}` }))
    const i18n = `source: 'en', locales: ['en', 'de']`
    const taken = await config(
      `{ app: { site: 'https://acme.dev/' }, og: true, i18n: { ${i18n} } }`,
    )
    expect([taken.app.site, taken.og?.site, taken.i18n?.site]).toEqual(
      Array(3).fill('https://acme.dev'),
    )
    const own = await config(
      `{ app: { site: 'https://acme.dev' }, og: { site: 'https://img.dev' }, i18n: { ${i18n}, site: 'https://all.dev' } }`,
    )
    expect([own.app.site, own.og?.site, own.i18n?.site]).toEqual([
      'https://acme.dev',
      'https://img.dev',
      'https://all.dev',
    ])
    const none = await config(`{ og: true, i18n: { ${i18n} } }`)
    expect([none.app, none.og, none.i18n].filter((part) => part && 'site' in part)).toEqual([])
    await expect(config(`{ app: { site: 'acme.dev' } }`)).rejects.toThrow('needs its protocol')
  })
})
