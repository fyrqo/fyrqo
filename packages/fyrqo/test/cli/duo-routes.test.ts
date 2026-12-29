import { afterAll, describe, expect, test } from 'bun:test'
import type { RouteDef } from '#router'
import { checkAdapter, loadConfig } from '../../src/cli/config.ts'
import { checkDuorynServer } from '../../src/cli/duo-build.ts'
import { type BuiltRoutes, duoRoutes } from '../../src/cli/duo-routes.ts'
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
  return { ...rest, may: may.map(({ pattern }) => pattern) }
}

describe('the routes that a server in Duoryn may answer', () => {
  test('an endpoint with nothing around it', async () => {
    expect(await said()).toEqual({
      around: [],
      may: ['/a'],
      stays: [],
      headers: [],
      files: true,
      islands: undefined,
      compared: undefined,
      hooks: undefined,
      told: false,
    })
  })

  test('none when something of the app runs around every request', async () => {
    const hooks = await said({}, { 'src/hooks.ts': '' })
    expect(hooks.around).toEqual(['`hooks.ts`'])
    expect(hooks.may).toEqual([])
    const options = await said({ options: { etag: true, lang: 'de', prerender: false } })
    expect(options.around).toEqual(['`etag`'])
    // A file is sent before any of these run.
    expect([hooks.files, options.files]).toEqual([true, true])
    const server = await said({ serveOptions: { port: 1, compression: true, reserve: 0.2 } })
    expect(server.around).toEqual(['`server.compression`'])
    expect(server.files).toBe(false)
  })

  test('headers that every answer has are no reason, others are', async () => {
    const all = [{ path: '/*', set: { 'X-A': '1' } }]
    expect((await said({ options: { headers: all } })).headers).toEqual([['x-a', '1']])
    const removed = [...all, { path: '/', remove: ['x-a'] }]
    expect((await said({ options: { headers: removed } })).headers).toEqual([['x-a', null]])
    for (const rule of [
      { path: '/a', set: { 'x-a': '1' } },
      { path: '/*', set: { 'cache-control': 'no-store' } },
    ])
      expect((await said({ options: { headers: [rule] } })).around).toEqual(['`headers`'])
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
    const guarded = { default: () => null, guard: () => true }
    const limited = Object.assign(() => answer(), {
      openapi: { summary: 'A', rateLimit: { max: 1 } },
    })
    const routes = [
      route('a', { layouts: [guarded] }),
      route('b', { page: shown }),
      route('c'),
      route('d', { endpoint: { GET: answer, revalidate: 5 } }),
      route('e', { endpoint: { GET: limited } }),
      page('f', { page: { ...shown, ssr: false } }),
      page('g', { page: { ...shown, guard: () => true } }),
      page('h', { layouts: [guarded] }),
      page('i', { loading: shown }),
    ]
    expect((await said({ routes })).stays).toEqual([
      { pattern: '/a', why: 'a layout above it does more than wrap pages' },
      { pattern: '/b', why: 'a page and an endpoint at one address' },
      { pattern: '/c', why: 'it has no `+server.ts`' },
      { pattern: '/d', why: 'it exports `revalidate`' },
      { pattern: '/e', why: '`route()` has `rateLimit`' },
      { pattern: '/f', why: 'the browser renders it (`ssr = false`)' },
      { pattern: '/g', why: 'it exports `guard`' },
      { pattern: '/h', why: 'a layout above it does more than wrap pages' },
      { pattern: '/i', why: 'a page with a `+loading` page' },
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
