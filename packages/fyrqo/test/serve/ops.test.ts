import { describe, expect, test } from 'bun:test'
import { profileOf } from '../../src/serve/features.ts'
import { createServer } from '../../src/serve/server.ts'
import type { Platform } from '../../src/serve/types.ts'
import { createHandler } from '../../src/server/handler.ts'
import { serverLifecycle } from '../../src/server/plugins.ts'

/** A fresh app each time: `init` is set on the function itself. */
const ok =
  () =>
  async (_r: Request, _p: Platform): Promise<Response> =>
    new Response('ok')
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

describe('readiness', () => {
  test('503 until init has run, 200 after, 503 while draining; liveness is 200 throughout', async () => {
    let finish: () => void = () => {}
    const app = Object.assign(ok(), {
      init: () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    })
    const s = createServer(app, { health: true })
    const ready = () => s.fetch(new Request('http://x/_fyrqo/ready'))
    const first = await ready()
    expect(first.status).toBe(503)
    expect(await first.json()).toEqual({ status: 'starting' })
    expect((await s.fetch(new Request('http://x/_fyrqo/health'))).status).toBe(200)
    // A request that comes in while init runs waits for it.
    const waiting = s.fetch(new Request('http://x/page'))
    await tick()
    finish()
    expect(await (await waiting).text()).toBe('ok')
    const now = await ready()
    expect(now.status).toBe(200)
    expect(await now.json()).toEqual({ status: 'ready' })
    s.drain()
    expect(await (await ready()).json()).toEqual({ status: 'draining' })
  })

  test('ready at once without init; a custom path', async () => {
    const s = createServer(ok(), { health: { readyPath: '/readyz' } })
    expect((await s.fetch(new Request('http://x/readyz'))).status).toBe(200)
  })

  test('an init that throws keeps the instance out of rotation', async () => {
    const errors: unknown[] = []
    const original = console.error
    console.error = (...a: unknown[]) => errors.push(a)
    try {
      const app = Object.assign(ok(), {
        init: async () => {
          throw new Error('no database')
        },
      })
      const s = createServer(app, { health: true })
      await tick()
      const ready = await s.fetch(new Request('http://x/_fyrqo/ready'))
      expect(ready.status).toBe(503)
      expect(await ready.json()).toEqual({ status: 'failed' })
      expect((await s.fetch(new Request('http://x/page'))).status).toBe(503)
      expect(errors.length).toBe(1)
      // Its next tries would write to the log in the middle of other tests.
      s.drain()
    } finally {
      console.error = original
    }
  })

  test("the handler runs src/hooks.ts init once, with the host's env, also on hosts that never call it", async () => {
    const seen: unknown[] = []
    const handler = createHandler({
      routes: [],
      manifest: { islands: {}, loader: '' },
      hooks: {
        init: ({ env }) => {
          seen.push(env.DB)
        },
      },
    })
    await handler(new Request('http://x/a'), { env: { DB: 'one' } })
    await handler(new Request('http://x/b'), { env: { DB: 'two' } })
    await handler.init?.({ DB: 'three' })
    expect(seen).toEqual(['one'])
  })
})

describe("the hooks' `env`", () => {
  const hooked = (seen: unknown[]) => {
    const note = (hook: string) => (app: { env: Readonly<Record<string, unknown>> }) =>
      void seen.push([hook, app.env.PATH, app.env.OWN])
    return createHandler({
      routes: [
        {
          id: '/',
          pattern: '/',
          layouts: [],
          endpoint: { GET: ({ platform }) => Response.json(Reflect.get(platform, 'env').PATH) },
        },
      ],
      manifest: { islands: {}, loader: '' },
      hooks: { init: note('init'), onStart: note('start'), onStop: note('stop') },
      lifecycle: serverLifecycle,
    })
  }
  const { PATH } = process.env

  test('has the variables of the process on a server, under its own, and so has `ctx.platform.env`', async () => {
    const seen: unknown[] = []
    const server = createServer(hooked(seen), { env: { OWN: 'yes' } })
    await server.start()
    const answer = await server.fetch(new Request('http://x/'))
    await server.stop(1000)
    expect(await answer.json()).toBe(PATH ?? '')
    expect(seen).toHaveLength(3)
    for (const [, path, own] of seen as unknown[][]) expect([path, own]).toEqual([PATH, 'yes'])

    const own = createServer(hooked(seen), { env: { PATH: 'mine' } })
    expect(await (await own.fetch(new Request('http://x/'))).json()).toBe('mine')
  })

  test('on a host without a server: its bindings alone, or the process when it has none', async () => {
    const worker: unknown[] = []
    await hooked(worker)(new Request('http://x/'), { env: { OWN: 'bound' } })
    expect(worker).toEqual([
      ['start', undefined, 'bound'],
      ['init', undefined, 'bound'],
    ])
    const lambda: unknown[] = []
    await hooked(lambda)(new Request('http://x/none'), { clientAddress: '192.0.2.1' })
    expect(lambda).toEqual([
      ['start', PATH, undefined],
      ['init', PATH, undefined],
    ])
  })
})

describe('metrics', () => {
  const app = async (r: Request): Promise<Response> => {
    const path = new URL(r.url).pathname
    return new Response('x', {
      status: path === '/missing' ? 404 : 200,
      headers: path === '/isr' ? { 'x-fyrqo-cache': 'HIT' } : {},
    })
  }

  test('counts by method and status, durations and ISR states; the checks are not counted', async () => {
    const s = createServer(app, { metrics: true, health: true })
    await s.fetch(new Request('http://x/'))
    await s.fetch(new Request('http://x/missing'))
    await s.fetch(new Request('http://x/isr'))
    await s.fetch(new Request('http://x/', { method: 'PROPFIND' }))
    await s.fetch(new Request('http://x/_fyrqo/health'))
    const res = await s.fetch(new Request('http://x/_fyrqo/metrics'))
    expect(res.headers.get('content-type')).toBe('text/plain; version=0.0.4; charset=utf-8')
    const text = await res.text()
    expect(text).toContain('fyrqo_requests_total{method="GET",route="",status="200"} 2\n')
    expect(text).toContain('fyrqo_requests_total{method="GET",route="",status="404"} 1\n')
    expect(text).toContain('fyrqo_requests_total{method="OTHER",route="",status="200"} 1\n')
    expect(text).toContain('fyrqo_request_duration_seconds_bucket{le="+Inf"} 4\n')
    expect(text).toContain('fyrqo_request_duration_seconds_count 4\n')
    expect(text).toContain('fyrqo_request_duration_seconds_bucket{le="10"} 4\n')
    expect(text).toContain('fyrqo_isr_total{state="HIT"} 1\n')
    expect(text).toContain('fyrqo_isr_total{state="MISS"} 0\n')
    // The scrape itself doesn't count.
    expect(text).toContain('fyrqo_requests_in_flight 0\n')
  })

  test('off by default; a custom path and buckets; a token when FYRQO_METRICS_TOKEN is set', async () => {
    expect(
      await (await createServer(app).fetch(new Request('http://x/_fyrqo/metrics'))).text(),
    ).toBe('x')
    const custom = createServer(app, { metrics: { path: '/m', buckets: [0.5] } })
    const text = await (await custom.fetch(new Request('http://x/m'))).text()
    expect(text).toContain('fyrqo_request_duration_seconds_bucket{le="0.5"} 0\n')
    expect(text).not.toContain('le="10"')
    const locked = createServer(app, { metrics: true, env: { FYRQO_METRICS_TOKEN: 's3cret' } })
    expect((await locked.fetch(new Request('http://x/_fyrqo/metrics'))).status).toBe(404)
    const wrong = { authorization: 'Bearer nope!!' }
    expect(
      (await locked.fetch(new Request('http://x/_fyrqo/metrics', { headers: wrong }))).status,
    ).toBe(404)
    const right = { authorization: 'Bearer s3cret' }
    expect(
      (await locked.fetch(new Request('http://x/_fyrqo/metrics', { headers: right }))).status,
    ).toBe(200)
  })
})

describe('profile', () => {
  const app = async (): Promise<Response> => new Response('x')
  const memory = {
    read: () => ({ rss: 2048, heapUsed: 1024 }),
    snapshot: async () => '{"snapshot":{}}',
  }
  const get = (s: ReturnType<typeof createServer>, path: string, token?: string) =>
    s.fetch(
      new Request(
        `http://x${path}`,
        token ? { headers: { authorization: `Bearer ${token}` } } : {},
      ),
    )

  test('off by default; readings as JSON, not counted as traffic', async () => {
    expect(await (await get(createServer(app), '/_fyrqo/profile')).text()).toBe('x')
    const s = createServer(app, { profile: true, metrics: true }, { host: 'bun', memory })
    const res = await get(s, '/_fyrqo/profile')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({ runtime: 'bun', rss: 2048, heapUsed: 1024 })
    const scrape = await (await get(s, '/_fyrqo/metrics')).text()
    expect(scrape).not.toContain('method="GET",status="200"')
  })

  test('heap snapshots: only with FYRQO_PROFILE_TOKEN outside dev, and the token guards everything', async () => {
    // No token in production: readings yes, the heap (which holds secrets) no.
    const open = createServer(app, { profile: true }, { host: 'bun', memory })
    expect((await get(open, '/_fyrqo/profile')).status).toBe(200)
    expect((await get(open, '/_fyrqo/profile?heap')).status).toBe(404)
    const env = { FYRQO_PROFILE_TOKEN: 's3cret' }
    const locked = createServer(app, { profile: { path: '/p' }, env }, { host: 'node', memory })
    expect((await get(locked, '/p')).status).toBe(404)
    expect((await get(locked, '/p?heap', 'nope!!')).status).toBe(404)
    const heap = await get(locked, '/p?heap', 's3cret')
    expect(heap.status).toBe(200)
    expect(heap.headers.get('content-disposition')).toMatch(
      /^attachment; filename="fyrqo-node-\d+\.heapsnapshot"$/,
    )
    expect(await heap.text()).toBe('{"snapshot":{}}')
    // A host that cannot take one says so.
    const deno = createServer(
      app,
      { profile: true, env },
      { host: 'deno', memory: { read: () => ({}) } },
    )
    const none = await get(deno, '/_fyrqo/profile?heap', 's3cret')
    expect([none.status, await none.text()]).toEqual([
      404,
      'Heap snapshots are not available on deno.',
    ])
  })

  test('profileOf: per stage, and heap snapshots in dev or with a token (fyrqo dev uses it too)', () => {
    expect(profileOf(undefined, 'dev', undefined)).toBeNull()
    expect(profileOf({ production: true }, 'dev', undefined)).toBeNull()
    expect(profileOf({ dev: true }, 'dev', undefined)).toEqual({
      path: '/_fyrqo/profile',
      token: '',
      heap: true,
      cpu: true,
      cpuMax: 60,
      timing: true,
    })
    expect(profileOf(true, 'production', undefined)?.heap).toBe(false)
    expect(profileOf(true, 'preview', 't')?.heap).toBe(true)
    expect(
      profileOf({ path: '/p', heap: true, cpuMaxSeconds: 5, slow: 250 }, 'production', 7),
    ).toEqual({
      path: '/p',
      token: '',
      heap: false,
      cpu: false,
      cpuMax: 5,
      timing: false,
      slow: 250,
    })
  })

  test('per stage: { production: false } is off in production', async () => {
    const s = createServer(app, { profile: { dev: true, production: false } }, { memory })
    expect(await (await get(s, '/_fyrqo/profile')).text()).toBe('x')
  })
})
