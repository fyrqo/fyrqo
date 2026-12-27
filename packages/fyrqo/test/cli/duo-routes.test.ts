import { afterAll, describe, expect, test } from 'bun:test'
import type { RouteDef } from '#router'
import { checkAdapter, loadConfig } from '../../src/cli/config.ts'
import { checkDuorynServer } from '../../src/cli/duo-build.ts'
import { type BuiltRoutes, duoRoutes, headerNames } from '../../src/cli/duo-routes.ts'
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

  test('a route that needs more than its own code stays JavaScript, with the reason', async () => {
    const guarded = { default: () => null, guard: () => true }
    const limited = Object.assign(() => answer(), {
      openapi: { summary: 'A', rateLimit: { max: 1 } },
    })
    const routes = [
      route('a', { layouts: [guarded] }),
      route('b', { page: { default: () => null } }),
      route('c'),
      route('d', { endpoint: { GET: answer, revalidate: 5 } }),
      route('e', { endpoint: { GET: limited } }),
    ]
    expect((await said({ routes })).stays).toEqual([
      { pattern: '/a', why: 'a layout above it does more than wrap pages' },
      { pattern: '/b', why: 'a page' },
      { pattern: '/c', why: 'it has no `+server.ts`' },
      { pattern: '/d', why: 'it exports `revalidate`' },
      { pattern: '/e', why: '`route()` has `rateLimit`' },
    ])
  })
})

describe('the headers that go on to the JavaScript', () => {
  test('the usual ones and those the bundle names, in lower case', () => {
    const names = headerNames(
      `request.headers.get("Api-Key"); h.has('x-tenant'); const n = "Stripe-Signature"`,
    )
    for (const name of ['cookie', 'accept', 'api-key', 'x-tenant', 'stripe-signature'])
      expect(names).toContain(name)
    expect(names).toEqual([...new Set(names)].sort())
  })

  test('and all that the crates of the app name, wherever they read them', () => {
    const names = headerNames(
      '',
      `let kind = said("Shop-Kind"); ctx.header("tenant"); headers.get(header::IF_UNMODIFIED_SINCE);
       headers.get(http::header::TE); HeaderName::from_static("tier"); let no = "not a header"; ctx.header("x-fyrqo-peer")`,
    )
    for (const name of ['shop-kind', 'tenant', 'if-unmodified-since', 'tier'])
      expect(names).toContain(name)
    for (const name of ['te', 'not a header', 'x-fyrqo-peer']) expect(names).not.toContain(name)
  })

  test('never what is about one connection or says who asks', () => {
    const names = headerNames(
      `h.get('x-fyrqo-peer'); h.get('Transfer-Encoding'); h.get('connection'); h.get('content-length')`,
    )
    for (const name of ['x-fyrqo-peer', 'transfer-encoding', 'connection', 'content-length'])
      expect(names).not.toContain(name)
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
    expect(() => checkDuorynServer(config)).toThrow('--runtime ts')
  })

  test('not with an adapter, and the error says what to do', () => {
    const adapter = { name: 'fyrqo/adapters/node', build: async () => {} }
    expect(() => checkAdapter(adapter, 'duoryn')).toThrow('leave out `adapter`')
  })
})
