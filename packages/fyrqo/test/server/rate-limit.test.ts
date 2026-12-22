import { describe, expect, test } from 'bun:test'
import { createHandler } from '../../src/server/handler.ts'
import { checkRateLimits, matchingRules } from '../../src/server/rate-limit.ts'

const memory = () => {
  const m = new Map<string, unknown>()
  return {
    get: async <T>(k: string) => (m.get(k) ?? null) as T | null,
    set: async (k: string, v: unknown) => {
      m.set(k, v)
    },
    delete: async (k: string) => {
      m.delete(k)
    },
  }
}

describe('rate limits', () => {
  test('a fixed window per client, with the IETF RateLimit fields', async () => {
    const kv = memory()
    const rules = matchingRules(
      { '/login': { limit: 2, window: 60 }, '/api/*': { limit: 9, window: 1 } },
      '/login',
    )
    expect(rules.map(([n]) => n)).toEqual(['/login'])
    const at = (ms: number, ip = '1.1.1.1') => checkRateLimits(rules, kv, () => ip, ms)
    const first = await at(10_000)
    expect(first.retryAfter).toBeUndefined()
    expect(first.headers).toEqual([
      ['RateLimit-Policy', '"/login";q=2;w=60'],
      ['RateLimit', '"/login";r=1;t=50'],
    ])
    expect((await at(11_000)).retryAfter).toBeUndefined()
    const refused = await at(12_000)
    expect(refused.retryAfter).toBe(48)
    expect(refused.headers[1]).toEqual(['RateLimit', '"/login";r=0;t=48'])
    // Another client has its own count; the next window starts again.
    expect((await at(12_000, '2.2.2.2')).retryAfter).toBeUndefined()
    expect((await at(60_000)).retryAfter).toBeUndefined()
  })

  test('global and session keys; names are structured-field strings', async () => {
    const kv = memory()
    const rules: [string, { limit: number; window: number; key: 'global' | 'session' }][] = [
      ['all "x"', { limit: 1, window: 10, key: 'global' }],
    ]
    expect((await checkRateLimits(rules, kv, () => 'a', 0)).headers[0]).toEqual([
      'RateLimit-Policy',
      '"all \\"x\\"";q=1;w=10',
    ])
    expect((await checkRateLimits(rules, kv, () => 'b', 0)).retryAfter).toBe(10)
    const bySession: typeof rules = [['s', { limit: 1, window: 10, key: 'session' }]]
    const seen: string[] = []
    await checkRateLimits(
      bySession,
      kv,
      (k) => {
        seen.push(k)
        return 'sid'
      },
      0,
    )
    expect(seen).toEqual(['session'])
  })

  test('the handler answers 429 before guards and handlers; config and route limits add up', async () => {
    let ran = 0
    const handle = createHandler({
      manifest: { islands: {}, loader: '' },
      routes: [
        {
          id: '/api/login',
          pattern: '/api/login',
          layouts: [],
          endpoint: {
            rateLimit: { limit: 1, window: 60 },
            guard: () => {
              ran++
            },
            POST: () => Response.json({ ok: true }),
          },
        },
      ],
      options: {
        rateLimit: { '/api/*': { limit: 5, window: 60 } },
        builtins: [],
        trustedOrigins: [],
      },
    })
    const post = () =>
      handle(new Request('http://localhost/api/login', { method: 'POST' }), {
        clientAddress: '9.9.9.9',
      })
    const ok = await post()
    expect(ok.status).toBe(200)
    expect(ok.headers.get('ratelimit-policy')).toBe('"/api/*";q=5;w=60, "/api/login";q=1;w=60')
    const refused = await post()
    expect(refused.status).toBe(429)
    expect(refused.headers.get('retry-after')).toMatch(/^\d+$/)
    expect(refused.headers.get('cache-control')).toBe('no-store')
    expect(ran).toBe(1)
  })
})

test('simultaneous requests to an async driver spend one shared allowance', async () => {
  const kv = memory()
  const rules = matchingRules({ '/**': { limit: 2, window: 60 } }, '/a')
  const replies = await Promise.all(
    Array.from({ length: 12 }, () => checkRateLimits(rules, kv, () => 'key', 10000)),
  )
  expect(replies.filter((r) => r.retryAfter === undefined)).toHaveLength(2)
})
