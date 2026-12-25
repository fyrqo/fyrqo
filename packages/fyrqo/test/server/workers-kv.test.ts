/**
 * What the framework keeps in Workers KV, on a namespace that takes one write per second to a key, as Cloudflare's
 * does: no request fails for a count, a longer life or a copy that KV refuses, and what must be kept is written later.
 */
import { afterEach, beforeEach, expect, jest, spyOn, test } from 'bun:test'
import type { EndpointModule } from '#router'
import { SESSION_IDLE } from '../../src/config/defaults.ts'
import { type AppOptions, createHandler } from '../../src/server/handler.ts'

/** A KV namespace: a second write or delete of a key within a second is an error. */
class Namespace {
  readonly kept = new Map<string, string>()
  readonly refused: string[] = []
  readonly #last = new Map<string, number>()
  async get(key: string): Promise<string | null> {
    return this.kept.get(key) ?? null
  }
  async put(key: string, text: string): Promise<void> {
    this.#write('PUT', key)
    this.kept.set(key, text)
  }
  async delete(key: string): Promise<void> {
    this.#write('DELETE', key)
    this.kept.delete(key)
  }
  #write(what: string, key: string): void {
    if (Date.now() - (this.#last.get(key) ?? 0) < 1000) {
      this.refused.push(key)
      throw new Error(`KV ${what} failed: 429 Too Many Requests`)
    }
    this.#last.set(key, Date.now())
  }
}

let KV = new Namespace()
let logged: ReturnType<typeof spyOn>
const tasks: Promise<unknown>[] = []
beforeEach(() => {
  KV = new Namespace()
  tasks.length = 0
  // The start of a minute: a limit counts by the minute, and a test that starts at its end would go into the next one.
  jest.useFakeTimers({ now: Date.UTC(2026, 0, 1) })
  logged = spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  logged.mockRestore()
  jest.useRealTimers()
})

/** Lets the time go on until `work` has ended, and says how many milliseconds that took. */
async function timed<T>(work: Promise<T>): Promise<[T, number]> {
  const from = Date.now()
  let over = false
  const end = () => {
    over = true
  }
  work.then(end, end)
  for (;;) {
    // A turn of the real event loop.
    for (let n = 0; n < 5; n++) await crypto.subtle.digest('SHA-1', new Uint8Array(1))
    if (over) return [await work, Date.now() - from]
    jest.advanceTimersByTime(50)
  }
}
const during = async <T>(work: Promise<T>): Promise<T> => (await timed(work))[0]

function app(endpoint: EndpointModule, options: AppOptions = {}) {
  const handler = createHandler({
    manifest: { islands: {}, loader: '' },
    routes: [{ id: '/x', pattern: '/x', layouts: [], endpoint }],
    options: { data: { kv: { driver: 'cloudflare-kv', binding: 'KV' } }, ...options },
  })
  const env = { KV, SESSION_SECRET: 'k'.repeat(32) }
  const waitUntil = (task: Promise<unknown>) => void tasks.push(task)
  return (init?: RequestInit) =>
    handler(new Request('http://localhost/x', init), { env, ctx: { waitUntil } })
}
const statuses = (all: Response[]) => all.map((r) => r.status)

test('a limit counts each of the requests that come at once, and none of them fails', async () => {
  const ask = app(
    { GET: () => Response.json('ok') },
    { rateLimit: { '/x': { limit: 5, window: 60, key: 'global' } } },
  )
  const all = await during(Promise.all(Array.from({ length: 7 }, () => ask())))
  expect(statuses(all)).toEqual([200, 200, 200, 200, 200, 429, 429])
  const left = all.map((r) => /r=(\d)/.exec(r.headers.get('ratelimit') ?? '')?.[1])
  expect(left).toEqual(['4', '3', '2', '1', '0', '0', '0'])
  // That is KV's way, and no fault to log.
  expect(KV.refused.length).toBeGreaterThan(1)
  expect(logged.mock.calls).toEqual([])
  // Another isolate goes on from what KV holds.
  jest.advanceTimersByTime(1000)
  const other = app(
    { GET: () => Response.json('ok') },
    { rateLimit: { '/x': { limit: 5, window: 60, key: 'global' } } },
  )
  expect((await during(other())).headers.get('ratelimit')).toContain('r=3;')
})

const session: EndpointModule = {
  GET: (ctx) => Response.json(['a', 'b', 'c'].map((key) => ctx.session.get(key) ?? null)),
  POST: async (ctx) => {
    ctx.session.set(await ctx.request.text(), 1)
    return Response.json('ok')
  },
}
/** A visitor with a stored session: `ask` sends its cookie. */
async function visitor() {
  const ask = app(session, { session: { cookie: 'sid', store: 'kv' } })
  const first = await during(ask({ method: 'POST', body: 'a' }))
  const cookie = first.headers.getSetCookie()[0]?.split(';')[0] ?? ''
  return (body?: string) =>
    ask({ headers: { cookie }, ...(body === undefined ? {} : { method: 'POST', body }) })
}

test('changes of a session within a second are all kept, the later ones a second later', async () => {
  const ask = await visitor()
  const [all, ms] = await timed(Promise.all([ask('b'), ask('c')]))
  expect(statuses(all)).toEqual([200, 200])
  expect(ms).toBeGreaterThanOrEqual(1000)
  expect(await (await during(ask())).json()).toEqual([1, 1, 1])
  expect(logged.mock.calls).toEqual([])
})

test('a session goes on when KV refuses to prolong it', async () => {
  const ask = await visitor()
  jest.advanceTimersByTime((SESSION_IDLE / 4) * 1000)
  // All in one moment: nothing in them waits for the time to go on.
  const all = await Promise.all([ask(), ask(), ask()])
  expect(statuses(all)).toEqual([200, 200, 200])
  // The first of them to write prolongs it, whichever that is.
  expect(all.filter((r) => r.headers.getSetCookie().length)).toHaveLength(1)
  expect(logged.mock.calls).toHaveLength(1)
})

/** `POST /x` with a key, whose handler gives `answers` in turn. */
function payment(...answers: number[]) {
  let runs = 0
  const ask = app({
    idempotent: {},
    POST: () => Response.json({ run: ++runs }, { status: answers[runs - 1] ?? 201 }),
  })
  return {
    runs: () => runs,
    pay: () => ask({ method: 'POST', headers: { 'idempotency-key': '"order-7"' } }),
  }
}

test('a quick request with an `Idempotency-Key` gets its answer, and a repeat the same one', async () => {
  const { runs, pay } = payment()
  const first = await during(pay())
  expect([first.status, await first.json()]).toEqual([201, { run: 1 }])
  const again = await during(pay())
  expect([again.status, await again.json()]).toEqual([201, { run: 1 }])
  expect([runs(), KV.refused, logged.mock.calls]).toEqual([1, [], []])
})

test('a repeat that comes too early gets its 409 at once, and its request lasts as long as the first', async () => {
  let finish = () => {}
  const work = new Promise<void>((end) => {
    finish = end
  })
  let begin = () => {}
  const begun = new Promise<void>((start) => {
    begin = start
  })
  const POST = async () => {
    begin()
    await work
    return Response.json('paid', { status: 201 })
  }
  const ask = app({ idempotent: {}, POST })
  const pay = () => ask({ method: 'POST', headers: { 'idempotency-key': '"order-8"' } })
  const first = pay()
  // Of two that come at once either may be the first.
  await during(begun)
  expect((await during(pay())).status).toBe(409)
  // Its promise and that of the first, which a Worker's runtime waits for before it ends their requests.
  expect(tasks).toHaveLength(2)
  const ended: number[] = []
  for (const [i, task] of tasks.entries()) void task.then(() => ended.push(i))
  await crypto.subtle.digest('SHA-1', new Uint8Array(1))
  expect(ended).toEqual([])
  finish()
  expect((await during(first)).status).toBe(201)
  await during(Promise.all(tasks))
  expect(ended.sort()).toEqual([0, 1])
})

test('after a server error the key is free again as soon as KV takes the next write', async () => {
  const { runs, pay } = payment(503)
  expect((await during(pay())).status).toBe(503)
  await during(Promise.all(tasks))
  const again = await during(pay())
  expect([again.status, runs(), logged.mock.calls]).toEqual([201, 2, []])
})

test('an answer KV does not keep still reaches the client', async () => {
  const { runs, pay } = payment()
  const put = KV.put.bind(KV)
  spyOn(KV, 'put').mockImplementation((key: string, text: string) =>
    key.startsWith('fyrqo:idem:')
      ? Promise.reject(new Error('KV PUT failed: 500'))
      : put(key, text),
  )
  const first = await during(pay())
  expect([first.status, await first.json()]).toEqual([201, { run: 1 }])
  expect(String(logged.mock.calls)).toContain('was not kept')
  // The note still says that it may have run.
  expect([(await during(pay())).status, runs()]).toEqual([409, 1])
})
