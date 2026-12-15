// `fyrqo/test`'s jobs (RFC 0024): `ctx.jobs.sent()`, `runJobs(ctx)` with `clock` (delays, retries, schedules), and the
// client of the Rust server's test hooks. The whole app (`loadApp`) is in `fixtures/testing-app` (testing.test.ts).
import { afterEach, describe, expect, test } from 'bun:test'
import { memoryKv } from '#data'
import { JobPayloadError, type Jobs, job } from '#jobs'
import { s } from '#openapi'
import { clock } from '../../src/cli/testing/clock.ts'
import { createContext } from '../../src/cli/testing/context.ts'
import { runJobs } from '../../src/cli/testing/jobs.ts'
import { parseRuns, parseSent, rustHooks } from '../../src/cli/testing/rust-hooks.ts'

afterEach(() => clock.restore())

const welcome = job({
  payload: s.object({ email: s.string() }),
  retry: { attempts: 2, backoff: 'fixed', minDelay: '1m' },
  async run(ctx, { email }) {
    if (email.startsWith('fail@')) throw new Error('the mail server said no')
    await ctx.kv.set(`welcomed:${email}`, true)
  },
})

const nightly = job({
  schedule: '0 2 * * *',
  async run(ctx) {
    await ctx.kv.set('nightly', ((await ctx.kv.get<number>('nightly')) ?? 0) + 1)
  },
})

describe('ctx.jobs of createContext', () => {
  test('by default each send is recorded, with when it is due, and nothing runs', async () => {
    const ctx = createContext()
    const before = Date.now()
    const id = await ctx.jobs.send('welcome', { email: 'a@b.c' }, { delay: '5m', key: 'a' })
    const sent = await ctx.jobs.sent()
    expect(sent).toMatchObject([
      { id, name: 'welcome', payload: { email: 'a@b.c' }, key: 'a', requestId: ctx.requestId },
    ])
    expect(sent[0]?.runAt).toBeGreaterThanOrEqual(before + 300_000)
    await ctx.jobs.clear()
    expect(await ctx.jobs.sent()).toEqual([])
    await expect(runJobs(ctx)).rejects.toThrow("createContext({ jobs: { 'send-receipt'")
  })

  test('a Jobs of your own is used, and its sends are recorded', async () => {
    const own: Jobs = {
      send: async () => 'own-id',
      failed: async () => [],
      retry: async (id) => id === 'dead',
    }
    const ctx = createContext({ jobs: own })
    expect(await ctx.jobs.send('anything')).toBe('own-id')
    expect(await ctx.jobs.retry('dead')).toBe(true)
    expect(await ctx.jobs.sent()).toMatchObject([{ id: 'own-id', name: 'anything' }])
  })

  test("with the app's jobs: checked sends, runs with the context's stores, delays and retries by the clock", async () => {
    // Midday: the ten minutes the test moves on never cross `nightly`'s 02:00 tick, whatever time it runs at.
    clock.set('2027-01-01T12:00:00Z')
    const kv = memoryKv()
    const ctx = createContext({ kv, jobs: { welcome, nightly } })
    await expect(ctx.jobs.send('welcome', { email: 1 })).rejects.toBeInstanceOf(JobPayloadError)
    await ctx.jobs.send('welcome', { email: 'now@b.c' })
    const keyed = await ctx.jobs.send('welcome', { email: 'later@b.c' }, { delay: '10m', key: 'k' })
    // The key of a waiting job queues nothing: listed once.
    expect(await ctx.jobs.send('welcome', { email: 'again@b.c' }, { key: 'k' })).toBe(keyed)
    await ctx.jobs.send('welcome', { email: 'fail@b.c' })
    expect((await ctx.jobs.sent()).map((j) => j.payload)).toEqual([
      { email: 'now@b.c' },
      { email: 'later@b.c' },
      { email: 'fail@b.c' },
    ])

    const first = await runJobs(ctx)
    expect(first.map((r) => [r.outcome, r.attempt])).toEqual([
      ['done', 1],
      ['retry', 1],
    ])
    expect(first[1]?.error).toBe('the mail server said no')
    expect(await kv.get('welcomed:now@b.c')).toBe(true)
    expect(await runJobs(ctx)).toEqual([]) // the rest is not due yet

    clock.advance('10m')
    const later = await runJobs(ctx)
    expect(later.map((r) => `${r.outcome} ${r.attempt}`).sort()).toEqual(['done 1', 'failed 2'])
    expect(await kv.get('welcomed:later@b.c')).toBe(true)
    expect(await ctx.jobs.failed()).toMatchObject([{ name: 'welcome', attempts: 2 }])
  })

  test('a schedule runs when the clock passes its tick, once however far it moved', async () => {
    clock.set('2027-01-01T01:00:00Z')
    const ctx = createContext({ jobs: { nightly } })
    expect(await runJobs(ctx)).toEqual([])
    clock.set('2027-01-01T02:00:30Z')
    expect(await runJobs(ctx)).toMatchObject([{ name: 'nightly', outcome: 'done' }])
    expect(await runJobs(ctx)).toEqual([])
    clock.set('2027-01-05T03:00:00Z') // four ticks passed: the latest runs, as a runner makes it up
    expect(await runJobs(ctx)).toHaveLength(1)
    expect(await ctx.kv.get('nightly')).toBe(2)
    expect(await ctx.jobs.sent()).toEqual([]) // ticks are not sends
  })

  test('runJobs refuses what the kit did not make', async () => {
    const stranger = { jobs: { sent: async () => [], clear: async () => {} } }
    await expect(runJobs(stranger)).rejects.toThrow('pass a context from createContext()')
  })
})

describe("the Rust server's test hooks, as the kit calls them", () => {
  test('reads what the server answers', () => {
    expect(
      parseSent({
        sent: [
          {
            id: 'j1',
            name: 'welcome',
            payload: { email: 'a@b.c' },
            attempts: 0,
            runAt: 5,
            key: 'k',
          },
        ],
      }),
    ).toEqual([{ id: 'j1', name: 'welcome', payload: { email: 'a@b.c' }, runAt: 5, key: 'k' }])
    expect(
      parseRuns({
        runs: [{ id: 'j1', name: 'welcome', attempt: 1, outcome: 'retry', error: 'no' }],
      }),
    ).toEqual([{ id: 'j1', name: 'welcome', attempt: 1, outcome: 'retry', error: 'no' }])
    expect(() => parseRuns({})).toThrow('without "runs"')
  })

  test('the key on every call, the clock told when it moved, since and now on each run', async () => {
    const calls: { method: string; path: string; auth: string | null; body: unknown }[] = []
    const send = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const request = new Request(input, init)
      const body: unknown = request.method === 'GET' ? undefined : await request.text()
      calls.push({
        method: request.method,
        path: new URL(request.url).pathname,
        auth: request.headers.get('authorization'),
        body: body ? JSON.parse(String(body)) : undefined,
      })
      if (request.method === 'GET') return Response.json({ sent: [] })
      if (new URL(request.url).pathname.endsWith('/jobs') && request.method === 'POST')
        return Response.json({ runs: [] })
      return new Response(null, { status: 204 })
    }
    const hooks = rustHooks(
      'http://127.0.0.1:1',
      'k3y',
      Object.assign(send, { preconnect: () => {} }),
    )
    await hooks.sync() // the clock has not moved: nothing to tell
    expect(calls).toEqual([])
    clock.advance('1h')
    await hooks.sync()
    await hooks.sync()
    await hooks.run()
    await hooks.jobs.sent()
    await hooks.jobs.clear()
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /_fyrqo/test/clock',
      'POST /_fyrqo/test/jobs',
      'GET /_fyrqo/test/jobs',
      'DELETE /_fyrqo/test/jobs',
    ])
    expect(calls.every((c) => c.auth === 'Bearer k3y')).toBe(true)
    expect(calls[0]?.body).toMatchObject({ offset: expect.any(Number) })
    expect(calls[1]?.body).toMatchObject({ since: expect.any(Number), now: expect.any(Number) })
  })

  test('says what a hook answered when it refused', async () => {
    const send = async (): Promise<Response> => new Response('nope', { status: 500 })
    const hooks = rustHooks(
      'http://127.0.0.1:1',
      'k',
      Object.assign(send, { preconnect: () => {} }),
    )
    await expect(hooks.jobs.sent()).rejects.toThrow('GET /jobs answered 500: nope')
  })
})
