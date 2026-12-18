// The built-in plugins (`fyrqo/plugins`, RFC 0031 §1) on the request handler: their code comes in only through
// `builtins`, a plugin can't take their names or places, and a limit is never skipped for want of its code.
import { describe, expect, spyOn, test } from 'bun:test'
import {
  apiDocs,
  cache,
  compression,
  cors,
  etag,
  health,
  idempotency,
  logs,
  metrics,
  openapi,
  profile,
  rateLimit,
  requestId,
  securityHeaders,
  sessions,
  telemetry,
} from 'fyrqo/plugins'
import type { RouteDef } from '#router'
import { BUILTIN_PLUGINS } from '../../src/server/builtins.ts'
import { corsCode } from '../../src/server/cors.ts'
import { etagCode } from '../../src/server/etag.ts'
import { createAppHandler, createHandler, json } from '../../src/server/index.ts'
import { definePlugin, pluginHost } from '../../src/server/plugins.ts'
import { rateLimitCode } from '../../src/server/rate-limit.ts'

const manifest = { islands: {}, loader: '' }
const routes: RouteDef[] = [
  { id: '/api/x', pattern: '/api/x', layouts: [], endpoint: { GET: () => json({ ok: true }) } },
  {
    id: '/api/limited',
    pattern: '/api/limited',
    layouts: [],
    endpoint: { rateLimit: { limit: 1, window: 60 }, GET: () => json({ ok: true }) },
  },
]
const CORS = { origins: ['https://app.example'] }

describe('the built-in plugins', () => {
  test('carry their options, frozen, and nothing else; each name is one of BUILTIN_PLUGINS', () => {
    const made = [
      cors(CORS),
      rateLimit({ '/a': { limit: 1, window: 1 } }),
      cache({ cdn: { host: 'cloudflare' } }),
      compression(),
      etag(),
      securityHeaders({ preset: 'strict' }),
      sessions(),
      idempotency(),
      openapi(),
      apiDocs(),
      health(),
      metrics(),
      profile(),
      telemetry(),
      logs(),
      requestId(),
    ]
    expect(made.map((p) => p.name)).toEqual([...BUILTIN_PLUGINS])
    for (const p of made) {
      expect(Object.isFrozen(p)).toBe(true)
      expect(Object.keys(p)).toEqual(['name', 'options'])
    }
    expect(cors(CORS).options).toBe(CORS)
    expect(rateLimit().options).toEqual({})
    expect(etag().options).toEqual({})
  })

  test("definePlugin refuses a built-in's name, and a value named like one runs no hooks", async () => {
    for (const name of BUILTIN_PLUGINS)
      expect(() => definePlugin({ name })).toThrow(/is a built-in/)
    let ran = 0
    const forged = { name: 'cors', before: () => void ran++ }
    const host = pluginHost([forged], routes)
    const app = createHandler({ routes, manifest, ...(host ? { plugins: host } : {}) })
    expect((await app(new Request('http://x/api/x'))).status).toBe(200)
    expect(ran).toBe(0)
  })
})

describe('createAppHandler: only the code it is given', () => {
  test('the same answers as createHandler when the code is passed', async () => {
    const options = { cors: CORS, etag: true }
    const lean = createAppHandler({
      routes,
      manifest,
      options,
      builtins: { cors: corsCode, etag: etagCode },
    })
    const full = createHandler({ routes, manifest, options })
    const ask = () => new Request('http://x/api/x', { headers: { origin: 'https://app.example' } })
    const [a, b] = [await lean(ask()), await full(ask())]
    expect([...a.headers]).toEqual([...b.headers])
    expect(a.headers.get('access-control-allow-origin')).toBe('https://app.example')
    expect(a.headers.get('etag')).toMatch(/^W\//)
    const preflight = new Request('http://x/api/x', {
      method: 'OPTIONS',
      headers: { origin: 'https://app.example', 'access-control-request-method': 'GET' },
    })
    expect((await lean(preflight)).status).toBe(204)
  })

  test('access and limits set without their code refuse to start; ETags and CDN purge warn and are off', async () => {
    expect(() => createAppHandler({ routes, manifest, options: { cors: CORS } })).toThrow(
      /`cors` is set, but the handler was made without the cors\(\) plugin's code/,
    )
    expect(() =>
      createAppHandler({
        routes,
        manifest,
        options: { rateLimit: { '/api/*': { limit: 1, window: 1 } } },
      }),
    ).toThrow(/rateLimit\(\) plugin's code/)
    expect(() =>
      createAppHandler({
        routes,
        manifest,
        options: { securityReport: { inventory: { version: 1, build: 'b' } } },
      }),
    ).toThrow(/securityHeaders\(\) plugin's code/)
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const app = createAppHandler({ routes, manifest, options: { etag: true } })
      expect(warn.mock.calls[0]?.[0]).toMatch(
        /`etag` is set, .*etag\(\) plugin's code.*; it is off/,
      )
      expect((await app(new Request('http://x/api/x'))).headers.get('etag')).toBeNull()
    } finally {
      warn.mockRestore()
    }
  })

  test("a route's rateLimit without the code refuses the request rather than let it through", async () => {
    const error = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const app = createAppHandler({ routes, manifest })
      expect((await app(new Request('http://x/api/limited'))).status).toBe(500)
      expect((await app(new Request('http://x/api/x'))).status).toBe(200)
      const limited = createAppHandler({ routes, manifest, builtins: { rateLimit: rateLimitCode } })
      const ask = () => limited(new Request('http://x/api/limited'), { clientAddress: '1.2.3.4' })
      expect((await ask()).status).toBe(200)
      expect((await ask()).status).toBe(429)
    } finally {
      error.mockRestore()
    }
  })

  test('without CORS code a cross-origin request gets no CORS headers (browsers keep it out)', async () => {
    const app = createAppHandler({ routes, manifest })
    const res = await app(
      new Request('http://x/api/x', { headers: { origin: 'https://app.example' } }),
    )
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
  })
})
