import { afterEach, describe, expect, test } from 'bun:test'
import { type App, createHandler, error, json } from '#server'

const LIVE = 'https://www.example.com'
const TRIAL = 'https://trial.example.com'

const app = (options: App['options'] = {}): App => ({
  manifest: { islands: {}, loader: '' },
  routes: [
    {
      id: 'items',
      pattern: '/items',
      layouts: [],
      endpoint: { GET: () => json([]), POST: () => json({}) },
    },
  ],
  options,
})
const from = (origin: string, init: RequestInit = {}) =>
  new Request('https://api.example.com/items', {
    ...init,
    headers: { origin, ...Object.fromEntries(new Headers(init.headers)) },
  })
const allowed = (response: Response) => response.headers.get('access-control-allow-origin')

afterEach(() => {
  delete process.env.TRIAL_ORIGINS
})

describe('cors.originsEnv: the host names the origins', () => {
  const cors = { origins: [LIVE], originsEnv: 'TRIAL_ORIGINS' }

  test('without the variable the origins of the build count', async () => {
    const handler = createHandler(app({ cors }))
    expect(allowed(await handler(from(LIVE)))).toBe(LIVE)
    expect(allowed(await handler(from(TRIAL)))).toBeNull()
  })

  test('the variable takes their place: commas, spaces, and an empty one is none', async () => {
    process.env.TRIAL_ORIGINS = `${TRIAL}, https://b.example.com\nhttps://c.example.com`
    const handler = createHandler(app({ cors }))
    for (const origin of [TRIAL, 'https://b.example.com', 'https://c.example.com'])
      expect(allowed(await handler(from(origin)))).toBe(origin)
    expect(allowed(await handler(from(LIVE)))).toBeNull()
    process.env.TRIAL_ORIGINS = ' '
    expect(allowed(await handler(from(LIVE)))).toBe(LIVE)
  })

  test('a binding of the platform, as Workers have it, for the preflight and the answer', async () => {
    const handler = createHandler(app({ cors }))
    const platform = { env: { TRIAL_ORIGINS: TRIAL } }
    const asked = { 'access-control-request-method': 'POST' }
    const preflight = await handler(from(TRIAL, { method: 'OPTIONS', headers: asked }), platform)
    expect([preflight.status, allowed(preflight)]).toEqual([204, TRIAL])
    expect(allowed(await handler(from(TRIAL), platform))).toBe(TRIAL)
    expect(allowed(await handler(from(LIVE), platform))).toBeNull()
  })

  test('forms are taken from the same origins', async () => {
    process.env.TRIAL_ORIGINS = TRIAL
    const handler = createHandler(app({ cors }))
    const form = {
      method: 'POST',
      body: 'a=1',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    }
    expect((await handler(from(TRIAL, form))).status).toBe(200)
    expect((await handler(from(LIVE, form))).status).toBe(403)
  })

  test('a channel answers the pages of the same origins', async () => {
    process.env.TRIAL_ORIGINS = TRIAL
    const handler = createHandler({ ...app({ cors }), channels: { news: { say: () => {} } } })
    const asked = (origin: string) =>
      new Request('https://api.example.com/_fyrqo/ch/news', {
        method: 'OPTIONS',
        headers: { origin, 'access-control-request-method': 'POST' },
      })
    expect(allowed(await handler(asked(TRIAL)))).toBe(TRIAL)
    expect((await handler(asked(LIVE))).status).toBe(403)
  })

  test('the rule of a path has it as well', async () => {
    process.env.TRIAL_ORIGINS = TRIAL
    const rules = [{ path: '/items', rules: { cors, from: { cors: '/items' } } }]
    const handler = createHandler(app({ rules }))
    expect(allowed(await handler(from(TRIAL)))).toBe(TRIAL)
    expect(allowed(await handler(from(LIVE)))).toBeNull()
  })

  test('a wrong value stops the start, and names the variable', () => {
    process.env.TRIAL_ORIGINS = `${TRIAL}/path`
    expect(() => createHandler(app({ cors }))).toThrow(
      `cors: TRIAL_ORIGINS: "${TRIAL}/path" is not an origin`,
    )
    process.env.TRIAL_ORIGINS = '*'
    expect(() => createHandler(app({ cors: { ...cors, credentials: true } }))).toThrow(
      'cors: TRIAL_ORIGINS: "*" cannot be combined with credentials',
    )
  })

  test('an empty list waits for the variable, and lets nobody in until then', async () => {
    const handler = createHandler(app({ cors: { origins: [], originsEnv: 'TRIAL_ORIGINS' } }))
    expect(allowed(await handler(from(LIVE)))).toBeNull()
    expect(() => createHandler(app({ cors: { origins: [] } }))).toThrow('at least one origin')
  })
})

describe('a `cache` rule that keeps answers out of caches', () => {
  const thrown = (cache: string, headers?: Record<string, string>) =>
    createHandler({
      ...app({
        rules: [
          {
            path: '/',
            rules: {
              cache,
              ...(headers && { headers: { set: headers } }),
              from: { cache: '/**', headers: '/**' },
            },
          },
        ],
      }),
      routes: [401, 403, 404, 422, 429, 500, 200].map((status) => ({
        id: `s${status}`,
        pattern: `/s${status}`,
        layouts: [],
        endpoint: {
          GET: () => {
            if (status === 200) return json({})
            if (status === 500) throw new Error('broken')
            throw error(status, 'no')
          },
        },
      })),
    })
  const said = async (handler: ReturnType<typeof createHandler>, status: number, cookie = '') => {
    const response = await handler(
      new Request(`https://api.example.com/s${status}`, { headers: cookie ? { cookie } : {} }),
    )
    expect(response.status).toBe(status)
    return response.headers.get('cache-control')
  }

  test('holds for what is thrown as well', async () => {
    const handler = thrown('no-store')
    for (const status of [200, 401, 403, 404, 422, 429, 500]) {
      expect(await said(handler, status)).toBe('no-store')
      expect(await said(handler, status, 'who=me')).toBe('no-store')
    }
  })

  test('one that lets caches keep an answer does not hold for an error', async () => {
    const handler = thrown('public, max-age=60')
    expect(await said(handler, 200)).toBe('public, max-age=60')
    for (const status of [401, 404, 500]) expect(await said(handler, status)).toBeNull()
  })

  test('a header rule still decides', async () => {
    const handler = thrown('no-store', { 'Cache-Control': 'private, max-age=5' })
    expect(await said(handler, 404)).toBe('private, max-age=5')
  })
})
