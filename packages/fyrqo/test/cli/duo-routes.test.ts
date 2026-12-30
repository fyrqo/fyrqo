import { afterAll, describe, expect, test } from 'bun:test'
import {
  COMPRESS_MIN_BYTES,
  COMPRESSIBLE,
  CSP_NONCE_SOURCE,
  SESSION_COOKIE,
  SESSION_MAX_AGE,
} from '#config/defaults'
import type { HeaderRule } from '#config/headers'
import type { RouteDef } from '#router'
import { pathRules, type Rules } from '#router/rules'
import { checkAdapter, loadConfig } from '../../src/cli/config.ts'
import { checkDuorynServer } from '../../src/cli/duo-build.ts'
import { type BuiltRoutes, duoRoutes } from '../../src/cli/duo-routes.ts'
import type { SetHeaders } from '../../src/cli/duo-rules.ts'
import { duoryn } from '../../src/cli/languages/duoryn.ts'
import { leads } from '../../src/cli/languages/matrix.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const answer = (): Response => new Response('ok')
const route = (id: string, more: Partial<RouteDef> = {}): RouteDef => ({
  id,
  pattern: `/${id}`,
  layouts: [],
  endpoint: { GET: answer },
  ...more,
})

/** What `duoRoutes` says of an app with these files besides the endpoint at `/a`. */
async function said(app: Partial<BuiltRoutes> = {}, files: Record<string, string> = {}) {
  const root = create({ 'src/routes/a/+server.ts': '', ...files })
  const config = await loadConfig(root, 'production')
  const { may, ...rest } = duoRoutes(config, { routes: [route('a')], ...app })
  return {
    ...rest,
    may: may.map(({ pattern }) => pattern),
    rules: may.map(({ rules }) => rules),
    asked: may.map(({ asked = [] }) =>
      asked.map(({ file, lists }) => [file.split('/routes/')[1], lists]),
    ),
  }
}

describe('the routes that a server in Duoryn may answer', () => {
  test('an endpoint with nothing around it', async () => {
    expect(await said()).toEqual({
      around: [],
      may: ['/a'],
      stays: [],
      rules: [new Map([['GET', { set: [] }]])],
      files: true,
      made: true,
      islands: undefined,
      compared: undefined,
      hooks: undefined,
      told: false,
      audits: true,
      begins: false,
      session: undefined,
      limits: undefined,
      tags: false,
      refusesSearch: false,
      packs: undefined,
      profiled: false,
      notes: undefined,
      trust: {},
      versions: undefined,
      asked: [[]],
    })
  })

  test('a query that does not fit is refused only where the app says so', async () => {
    expect((await said({ options: { invalidSearch: '400' } })).refusesSearch).toBe(true)
    expect((await said({ options: { invalidSearch: 'defaults' } })).refusesSearch).toBe(false)
  })

  test('sessions in their cookies, with the defaults, and none with a store', async () => {
    const cookies = await said({ options: { session: { idle: 60 } } })
    expect(cookies).toMatchObject({
      around: [],
      may: ['/a'],
      session: { idle: 60, maxAge: SESSION_MAX_AGE, cookie: SESSION_COOKIE },
    })
    const stored = await said({ options: { session: { store: 'kv' } } })
    expect(stored).toMatchObject({ around: ['`session.store`'], may: [] })
  })

  test('none when something of the app runs around every request', async () => {
    const hooks = await said({}, { 'src/hooks.ts': '' })
    expect(hooks.around).toEqual(['`hooks.ts`'])
    expect(hooks.may).toEqual([])
    const options = await said({
      options: {
        cdn: { host: 'cloudflare' },
        trailingSlash: 'ignore',
        lang: 'de',
        prerender: false,
      },
    })
    expect(options.around).toEqual([])
    // A file is sent before any of these run.
    expect([hooks.files, options.files]).toEqual([true, true])
    const server = await said({ serveOptions: { port: 1, tls: {}, reserve: 0.2 } })
    expect(server.around).toEqual(['`server.tls`'])
    expect(server.files).toBe(false)
  })

  test('the log and the ids of requests', async () => {
    const all = {
      logs: { format: 'text' },
      requestId: { header: 'X-Trace' },
      metrics: true,
      profile: { slow: 100 },
      telemetry: { sample: 0.1 },
      trustProxy: 2,
    }
    const kinds = { lines: true, counts: true, slow: true, traces: true }
    const told = { notes: { id: 'x-trace', ...kinds }, trust: { trustProxy: 2 } }
    expect(await said({ serveOptions: all })).toMatchObject({ around: [], ...told, files: true })
    // The collector gets the counts too.
    const traced = await said({ serveOptions: { telemetry: true } })
    expect(traced.notes).toMatchObject({ lines: false, counts: true, slow: false, traces: true })
    // What the app does with a line, only its JavaScript can.
    const own = await said({ serveOptions: { logs: { write: () => {} } } })
    expect(own.around).toEqual(['`server.logs.write`'])
    const many = await said({ serveOptions: { metrics: { buckets: Array(501).fill(1) } } })
    expect(many.around).toEqual(['`server.metrics.buckets`'])
  })

  test('tags, compression and profiles, but for settings that only the JavaScript can follow', async () => {
    const all = { compression: true, profile: true, fetch: { responseBytes: 9 } }
    expect(await said({ options: { etag: true }, serveOptions: all })).toMatchObject({
      around: [],
      tags: true,
      profiled: true,
      packs: { least: COMPRESS_MIN_BYTES, types: COMPRESSIBLE },
      files: true,
    })
    const off = await said({ serveOptions: { compression: { enabled: false }, profile: false } })
    expect(off).toMatchObject({ around: [], packs: undefined, profiled: false })
    const own = { minBytes: 9, types: '^text/', gzipLevel: { static: 5 }, cacheEntries: 3 }
    expect((await said({ serveOptions: { compression: own } })).packs).toEqual({
      least: 9,
      types: '^text/',
    })
    for (const [name, options] of Object.entries({
      'compression.encodings': { compression: { encodings: ['gzip'] } },
      'compression.types': { compression: { types: /^text/i } },
      'compression.brotliQuality.dynamic': { compression: { brotliQuality: { dynamic: 1 } } },
    }))
      expect((await said({ serveOptions: options })).around).toEqual([`\`server.${name}\``])
  })

  test('an endpoint answers by `api.version`, but not where a rule names its other address', async () => {
    const routes = ['a', 'v2/a', 'v2/b', 'b'].map((id) => route(`api/${id}`))
    const files = Object.fromEntries(routes.map(({ id }) => [`src/routes/${id}/+server.ts`, '']))
    const version = { header: 'Api-Version', prefix: '/api', segment: 'v{version}' }
    const rules = pathRules({ '/api/b': { cache: 'no-store' } })
    const { around, versions } = await said({ routes, options: { api: { version }, rules } }, files)
    expect(around).toEqual([])
    expect(versions).toEqual({ rule: version, own: new Set(['/api/v2/a']) })
  })

  test('a route has the header rules that hold for all of its addresses', async () => {
    const files = { 'src/routes/b/[id]/+server.ts': '', 'src/routes/b/new/+server.ts': '' }
    const routes = [
      route('a'),
      route('b/[id]', { pattern: '/b/[id]' }),
      route('b/new', { pattern: '/b/new' }),
    ]
    const setsOf = async (...headers: HeaderRule[]) => {
      const { around, rules, stays } = await said({ routes, options: { headers } }, files)
      expect(around).toEqual([])
      return {
        sets: rules.map((all) => all?.get('GET')?.set),
        why: stays.map(({ pattern, why }) => `${pattern}: ${why}`),
      }
    }
    const all = { path: '/*', set: { 'X-A': '1' } }
    const one: SetHeaders = [['x-a', '1']]
    expect(await setsOf(all)).toEqual({ sets: [one, one, one], why: [] })
    expect((await setsOf(all, { path: '/', remove: ['x-a'] })).sets[0]).toEqual([['x-a', null]])
    // The last rule that names a header has the say.
    const under = { path: '/b/*', set: { 'x-a': '2', 'X-B': 'b' } }
    const two: SetHeaders = [
      ['x-a', '2'],
      ['x-b', 'b'],
    ]
    expect((await setsOf(all, under)).sets).toEqual([one, two, two])
    expect((await setsOf(under, all)).sets[1]).toEqual([
      ['x-a', '1'],
      ['x-b', 'b'],
    ])
    expect(await setsOf({ path: '/b/new', set: { 'x-a': '3' } })).toEqual({
      sets: [[], [['x-a', '3']]],
      why: ['/b/[id]: the rule for `/b/new` holds for some of its addresses only'],
    })
    // What an answer has of its own depends on the answer.
    expect(await setsOf({ path: '/a', set: { 'cache-control': 'no-store' } })).toEqual({
      sets: [[], []],
      why: ['/a: a header rule for `cache-control`'],
    })
    const policy = { 'content-security-policy': `script-src ${CSP_NONCE_SOURCE}` }
    expect((await setsOf({ path: '/a', set: policy })).why).toEqual([
      '/a: its answers have a nonce (`security.cspNonce`)',
    ])
  })

  test('rules of the config, the route and its methods, the most specific last', async () => {
    const files = { 'src/routes/b/[id]/+server.ts': '' }
    const cors = { origins: ['https://a.example'] }
    const post = Object.assign(() => answer(), {
      openapi: { rules: { bodyLimit: 5, cors: false } },
    })
    const layouts = [{ default: () => null, rules: { headers: { 'x-l': 'layout' } } }]
    const endpoint = { GET: answer, POST: post, cache: 'public' }
    const one = { ...route('b/[id]', { pattern: '/b/[id]', layouts, endpoint }) }
    const rulesAt = async (path: string, rule: Rules) => {
      const [first] = pathRules({ [path]: rule })
      const options = { cors, rules: first ? [first] : [] }
      const { around, rules, stays } = await said({ routes: [one], options }, files)
      expect(around).toEqual([])
      return stays[0]?.why ?? Object.fromEntries(rules[0] ?? [])
    }
    const set: SetHeaders = [['x-l', 'layout']]
    expect(await rulesAt('/b/**', { bodyLimit: 9 })).toEqual({
      GET: { set, cors, cache: 'public', bodyLimit: 9 },
      POST: { set, cors: undefined, cache: 'public', bodyLimit: 5 },
    })
    expect(await rulesAt('/b/one', { bodyLimit: 9 })).toBe(
      'the rule for `/b/one` holds for some of its addresses only',
    )
    expect(await rulesAt('/c', { timeout: 5 })).toHaveProperty('GET')
    expect(await rulesAt('/**', { timeout: 5 })).toMatchObject({ GET: { timed: true } })
    const limited = { rateLimit: { limit: 1, window: 1 } }
    expect(await rulesAt('/**', limited)).toBe('a rule for `rateLimit`')
    // Its GET has copies, which the program gives out.
    expect(await rulesAt('/**', { revalidate: 5 })).toBe('beside answers with `revalidate`')
    expect(await rulesAt('/**', { headers: { a: 'b' } })).toHaveProperty('GET')
  })

  test('`security.report` is no reason, and the compiler learns which headers it compares', async () => {
    const headers = [{ path: '/*', set: { 'X-Frame-Options': 'DENY' }, remove: ['Server'] }]
    const securityReport = { inventory: { version: 1, build: 'a', scripts: {}, headers } }
    const { around, compared } = await said({ options: { securityReport } })
    expect(around).toEqual([])
    expect(compared).toEqual(['x-frame-options', 'server'])
  })

  test('a route that needs more than its own code stays JavaScript, with the reason', async () => {
    const shown = { default: () => null }
    const page = (id: string, more: Partial<RouteDef> = {}): RouteDef => {
      const { endpoint: _none, ...rest } = route(id, { page: shown, ...more })
      return rest
    }
    const timed = { default: () => null, search: {} }
    const limited = Object.assign(() => answer(), {
      openapi: { summary: 'A', rateLimit: { max: 1 } },
    })
    const routes = [
      route('a', { layouts: [timed] }),
      route('b', { page: shown }),
      route('c'),
      route('d', { endpoint: { GET: answer, revalidate: 5 } }),
      route('e', { endpoint: { GET: limited } }),
      page('f', { page: { ...shown, ssr: false } }),
      page('g', { page: { ...shown, prerender: true } }),
      page('h', { layouts: [timed] }),
    ]
    expect((await said({ routes })).stays).toEqual([
      { pattern: '/a', why: 'a layout above it does more than wrap pages' },
      { pattern: '/b', why: 'a page and an endpoint at one address' },
      { pattern: '/c', why: 'it has no `+server.ts`' },
      { pattern: '/d', why: 'it exports `revalidate`' },
      { pattern: '/e', why: '`route()` has `rateLimit`' },
      { pattern: '/f', why: 'the browser renders it (`ssr = false`)' },
      { pattern: '/g', why: 'only for addresses that `prerender` made no file for' },
      { pattern: '/h', why: 'a layout above it does more than wrap pages' },
    ])
  })

  test('the files on the way to a route that have a guard or hooks, the outermost first', async () => {
    const hook = (): undefined => undefined
    const layouts = [
      { default: () => null, before: [hook], guard: hook },
      { default: () => null, before: [] },
      { default: () => null, after: [hook] },
    ]
    const layoutIds = ['+layout', 'a/+layout', 'a/b/+layout']
    const files = { 'src/routes/+layout.tsx': '', 'src/routes/a/b/c/+server.ts': '' }
    const endpoint = { GET: answer, guard: hook }
    const routes = [route('a/b/c', { layouts, layoutIds, endpoint })]
    expect((await said({ routes }, files)).asked).toEqual([
      [
        ['+layout.tsx', ['guard', 'before']],
        ['a/b/+layout.ts', ['after']],
        ['a/b/c/+server.ts', ['guard']],
      ],
    ])
  })
})

describe('where a server in Duoryn runs', () => {
  test('on the systems of the matrix with a native form', () => {
    const on = (system: 'linux-x64' | 'linux-x64-musl' | 'linux-arm64' | 'windows-x64') =>
      leads(duoryn, { host: 'bun', system, machine: 'linux-x64' })
    expect(on('linux-x64')).toBeUndefined()
    expect(on('linux-x64-musl')).toBeUndefined()
    expect(on('linux-arm64')).toContain('no native form')
    expect(on('windows-x64')).toContain('no native form')
  })

  test('a build for another system stops and names what works there', async () => {
    const root = create({ 'fyrqo.config.ts': 'export default {}' })
    const config = await loadConfig(root, 'production', {
      runtime: 'duoryn',
      system: 'linux-arm64',
    })
    await expect(checkDuorynServer(config)).rejects.toThrow('--runtime ts')
  })

  test('a compiler that is too old stops the build, and the error says what to get', async () => {
    const root = create({
      'fyrqo.config.ts': "export default { duoryn: { compiler: 'old.mjs' } }",
      'old.mjs': "console.log('duoryn 0.13.0 (portable, WebAssembly)')",
    })
    const config = await loadConfig(root, 'production', {
      runtime: 'duoryn',
      system: 'linux-x64',
    })
    await expect(checkDuorynServer(config)).rejects.toThrow('needs Duoryn 0.17.0 or newer')
  })

  test('not with an adapter, and the error says what to do', () => {
    const adapter = { name: 'fyrqo/adapters/node', build: async () => {} }
    expect(() => checkAdapter(adapter, 'duoryn')).toThrow('leave out `adapter`')
  })
})
