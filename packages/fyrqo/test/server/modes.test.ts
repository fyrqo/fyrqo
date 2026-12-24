import { afterEach, describe, expect, test } from 'bun:test'
import type { RouteDef } from '#router'
import type { RouteLists } from '#spec'
import { createHandler, type Handler, json } from '../../src/server/index.ts'
import { SSRNode } from '../../src/server/runtime.ts'

const manifest = { islands: {}, loader: '' }
const routes: RouteDef[] = [
  {
    id: '/',
    pattern: '/',
    layouts: [],
    page: { default: () => new SSRNode('<p>home</p>') as never },
  },
  {
    id: '/api/users',
    pattern: '/api/users',
    layouts: [],
    endpoint: {
      GET: () => json([{ id: 1 }]),
      POST: () => json({ created: true }, { status: 201 }),
    },
  },
  {
    id: '/both',
    pattern: '/both',
    layouts: [],
    page: { default: () => new SSRNode('<p>page</p>') as never },
    endpoint: { GET: () => json({ api: true }) },
  },
]
const html = { accept: 'text/html' }

afterEach(() => {
  delete process.env.FYRQO_ROUTES_INCLUDE
  delete process.env.FYRQO_ROUTES_EXCLUDE
})

describe('route lists (backend.routes)', () => {
  const api = createHandler({
    routes,
    manifest,
    options: { routes: { include: [{ path: '/api', exact: false }] } },
  })

  test('include: the routes under its paths answer; the rest are 404', async () => {
    expect(await (await api(new Request('http://x/api/users'))).json()).toEqual([{ id: 1 }])
    const page = await api(new Request('http://x/', { headers: html }))
    expect(page.status).toBe(404)
    // No page is served: errors are JSON, even for browsers.
    expect(page.headers.get('content-type')).toBe('application/problem+json')
    expect(await page.json()).toMatchObject({ status: 404, detail: 'Not found' })
    const unknown = await api(new Request('http://x/nope', { headers: html }))
    expect(unknown.headers.get('content-type')).toBe('application/problem+json')
  })
  test('a served route with a page and an endpoint serves both', async () => {
    const both = createHandler({
      routes,
      manifest,
      options: { routes: { include: [{ path: '/both', exact: false }] } },
    })
    expect(
      (await both(new Request('http://x/both', { headers: html }))).headers.get('content-type'),
    ).toContain('text/html')
    expect(await (await both(new Request('http://x/both'))).json()).toEqual({ api: true })
  })
  test('exclude, after include; exact: that path alone', async () => {
    const app = createHandler({
      routes,
      manifest,
      options: {
        routes: {
          exclude: [
            { path: '/', exact: true },
            { path: '/api', exact: false },
          ],
        },
      },
    })
    expect((await app(new Request('http://x/', { headers: html }))).status).toBe(404)
    expect((await app(new Request('http://x/api/users'))).status).toBe(404)
    expect((await app(new Request('http://x/both', { headers: html }))).status).toBe(200)
  })
  test('deploy-time lists narrow the build, never widen it (env, or a platform binding)', async () => {
    const app = createHandler({ routes, manifest })
    expect((await app(new Request('http://x/', { headers: html }))).status).toBe(200)
    const bound = await app(new Request('http://x/', { headers: html }), {
      env: { FYRQO_ROUTES_INCLUDE: '/api' },
    })
    expect(bound.status).toBe(404)
    process.env.FYRQO_ROUTES_EXCLUDE = '/api, /both'
    const fromEnv = createHandler({ routes, manifest })
    expect((await fromEnv(new Request('http://x/api/users'))).status).toBe(404)
    expect((await fromEnv(new Request('http://x/', { headers: html }))).status).toBe(200)
    // The build serves /api alone: a deployment can't bring the pages back.
    delete process.env.FYRQO_ROUTES_EXCLUDE
    process.env.FYRQO_ROUTES_INCLUDE = '/'
    expect((await api(new Request('http://x/', { headers: html }))).status).toBe(404)
    expect(api.served('/api/users')).toBe(true)
    expect(api.served('/')).toBe(false)
  })
  test('the lists cover realtime channels, however a request spells the name', async () => {
    const serving = (lists: RouteLists) =>
      createHandler({
        routes,
        manifest,
        channels: { chat: {}, ops: {} },
        options: { routes: lists },
      })
    const status = async (app: Handler, name: string, env = {}) => {
      const headers = { accept: 'text/event-stream' }
      const answer = await app(new Request(`http://x/_fyrqo/ch/${name}`, { headers }), { env })
      await answer.body?.cancel()
      return answer.status
    }
    const web = serving({ exclude: [{ path: '/_fyrqo/ch/ops', exact: false }] })
    expect(await status(web, 'chat')).toBe(200)
    for (const name of ['ops', '%6Fps']) expect(await status(web, name)).toBe(404)
    expect(await status(web, 'chat', { FYRQO_ROUTES_EXCLUDE: '/_fyrqo/ch' })).toBe(404)
    const include = [{ path: '/api', exact: false }]
    expect(await status(serving({ include }), 'chat')).toBe(404)
    const both = serving({ include: [...include, { path: '/_fyrqo/ch', exact: false }] })
    expect(await status(both, 'chat')).toBe(200)
  })
})

describe('CORS', () => {
  const app = createHandler({
    routes,
    manifest,
    options: {
      cors: { origins: ['https://app.example'], credentials: true, exposeHeaders: ['x-total'] },
    },
  })
  const preflight = (origin: string, extra: Record<string, string> = {}): Request =>
    new Request('http://x/api/users', {
      method: 'OPTIONS',
      headers: { origin, 'access-control-request-method': 'POST', ...extra },
    })

  test('preflights from allowed origins get 204 with the allowed methods and headers', async () => {
    const res = await app(
      preflight('https://app.example', {
        'access-control-request-headers': 'content-type, x-token',
      }),
    )
    expect(res.status).toBe(204)
    expect(res.headers.get('access-control-allow-origin')).toBe('https://app.example')
    expect(res.headers.get('access-control-allow-methods')).toBe(
      'GET, HEAD, POST, PUT, PATCH, DELETE',
    )
    expect(res.headers.get('access-control-allow-headers')).toBe('content-type, x-token')
    expect(res.headers.get('access-control-allow-credentials')).toBe('true')
    expect(res.headers.get('access-control-max-age')).toBe('600')
  })
  test('preflights from other origins are refused', async () => {
    const res = await app(preflight('https://evil.example'))
    expect(res.status).toBe(403)
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
  })
  test('responses to allowed origins carry the CORS headers and vary on origin', async () => {
    const res = await app(
      new Request('http://x/api/users', { headers: { origin: 'https://app.example' } }),
    )
    expect(res.headers.get('access-control-allow-origin')).toBe('https://app.example')
    expect(res.headers.get('access-control-expose-headers')).toBe('x-total')
    expect(res.headers.get('vary')).toContain('origin')
    const other = await app(
      new Request('http://x/api/users', { headers: { origin: 'https://evil.example' } }),
    )
    expect(other.headers.get('access-control-allow-origin')).toBeNull()
    expect(other.headers.get('vary')).toContain('origin')
  })
  test('CORS origins may also post forms (they are trusted); others still get 403', async () => {
    const form = (origin: string): Request =>
      new Request('http://x/api/users', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
        body: 'a=1',
      })
    expect((await app(form('https://app.example'))).status).toBe(201)
    expect((await app(form('https://evil.example'))).status).toBe(403)
  })
  test('wildcard without credentials; a custom header list and max age', async () => {
    const open = createHandler({
      routes,
      manifest,
      options: { cors: { origins: ['*'], headers: ['content-type'], maxAge: 5 } },
    })
    const res = await open(
      preflight('https://any.example', { 'access-control-request-headers': 'x-other' }),
    )
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect(res.headers.get('access-control-allow-headers')).toBe('content-type')
    expect(res.headers.get('access-control-max-age')).toBe('5')
    expect(res.headers.get('access-control-allow-credentials')).toBeNull()
  })
  test('configurations browsers would reject fail at startup', () => {
    expect(() => createHandler({ routes, manifest, options: { cors: { origins: [] } } })).toThrow(
      'at least one origin',
    )
    expect(() =>
      createHandler({ routes, manifest, options: { cors: { origins: ['*'], credentials: true } } }),
    ).toThrow('cannot be combined')
    expect(() =>
      createHandler({ routes, manifest, options: { cors: { origins: ['https://a.dev/path'] } } }),
    ).toThrow('is not an origin')
  })
  test('off by default: no CORS headers, OPTIONS goes to the app', async () => {
    const plain = createHandler({ routes, manifest })
    const res = await plain(preflight('https://app.example'))
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
  })
})
