import { afterEach, describe, expect, test } from 'bun:test'
import type { RouteDef } from '#router'
import { createHandler, json } from '../../src/server/index.ts'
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
  delete process.env.FYRQO_MODE
})

describe('api mode', () => {
  const api = createHandler({ routes, manifest, options: { mode: 'api' } })

  test('endpoints answer; pages do not exist', async () => {
    expect(await (await api(new Request('http://x/api/users'))).json()).toEqual([{ id: 1 }])
    const page = await api(new Request('http://x/', { headers: html }))
    expect(page.status).toBe(404)
    expect(page.headers.get('content-type')).toContain('application/json')
    expect(await page.json()).toEqual({ status: 404, message: 'Not found' })
    const both = await api(new Request('http://x/both', { headers: html }))
    expect(await both.json()).toEqual({ api: true })
  })
  test('unknown URLs are JSON 404s, even for browsers', async () => {
    const res = await api(new Request('http://x/nope', { headers: html }))
    expect(res.status).toBe(404)
    expect(res.headers.get('content-type')).toContain('application/json')
  })
  test('FYRQO_MODE overrides the build at deploy time (env, or a platform binding)', async () => {
    const app = createHandler({ routes, manifest, options: { mode: 'app' } })
    expect((await app(new Request('http://x/', { headers: html }))).status).toBe(200)
    const asApi = await app(new Request('http://x/', { headers: html }), {
      env: { FYRQO_MODE: 'api' },
    })
    expect(asApi.status).toBe(404)
    process.env.FYRQO_MODE = 'api'
    const fromEnv = createHandler({ routes, manifest })
    expect((await fromEnv(new Request('http://x/', { headers: html }))).status).toBe(404)
    process.env.FYRQO_MODE = 'nonsense'
    const ignored = createHandler({ routes, manifest })
    expect((await ignored(new Request('http://x/', { headers: html }))).status).toBe(200)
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
