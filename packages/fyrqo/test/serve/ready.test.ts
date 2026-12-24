/** `ready` in `src/hooks.ts` (RFC 0045): what the readiness check answers, and how often it is asked. */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { sqlite } from '#data'
import { Check } from '../../src/serve/check.ts'
import { createServer } from '../../src/serve/server.ts'
import type { ServeOptions } from '../../src/serve/types.ts'
import { createHandler, type Hooks } from '../../src/server/handler.ts'
import { serverLifecycle } from '../../src/server/plugins.ts'
import { error as httpError } from '../../src/server/responses.ts'

const app = (hooks: Hooks) =>
  createHandler({
    manifest: { islands: {}, loader: '' },
    routes: [],
    hooks,
    lifecycle: serverLifecycle,
  })
const serverOf = (hooks: Hooks, options: ServeOptions = {}) =>
  createServer(app(hooks), { health: { timeout: 40 }, ...options })
type Server = ReturnType<typeof serverOf>
const ask = async (server: Server) => {
  const answer = await server.fetch(new Request('http://x/_fyrqo/ready'))
  return [answer.status, await answer.text()]
}
const READY = [200, '{"status":"ready"}']
const FAILED = [503, '{"status":"check failed"}']
const never = () => new Promise<never>(() => {})

let logged: string[] = []
let spies: { mockRestore(): void }[] = []
beforeEach(() => {
  logged = []
  const note = (...line: unknown[]) => void logged.push(line.join(' '))
  spies = [spyOn(console, 'error'), spyOn(console, 'warn')].map((s) => s.mockImplementation(note))
})
afterEach(() => {
  for (const spy of spies) spy.mockRestore()
})

test('it gets the stores and the env of the app; what it returns counts for nothing', async () => {
  const db = sqlite(':memory:')
  const seen: unknown[] = []
  const server = serverOf(
    {
      drivers: { db: () => db },
      ready: async (ctx) => {
        seen.push(ctx.env.REGION, await ctx.db.query('select 1 as one'))
        return false
      },
    },
    { env: { REGION: 'eu' } },
  )
  expect(await ask(server)).toEqual(READY)
  expect(seen).toEqual(['eu', [{ one: 1 }]])
})

test('it answers 503 while it throws; the reason is in the log, once for each change', async () => {
  let down: unknown
  const server = serverOf({
    ready() {
      if (down) throw down
    },
  })
  expect(await ask(server)).toEqual(READY)
  expect(logged).toEqual([])
  down = new Error('db.internal refused')
  for (let i = 0; i < 3; i++) expect(await ask(server)).toEqual(FAILED)
  expect(logged).toHaveLength(1)
  expect(logged[0]).toContain(
    'not ready: `ready` in src/hooks.ts failed: Error: db.internal refused',
  )
  down = undefined
  for (let i = 0; i < 2; i++) expect(await ask(server)).toEqual(READY)
  expect(logged.slice(1)).toEqual(['[fyrqo] ready again: `ready` in src/hooks.ts works'])
  // An answer that says no is no, returned or thrown.
  down = httpError(503, 'no search')
  expect(await ask(server)).toEqual(FAILED)
  expect(logged).toHaveLength(3)
  // Its head says as much as its answer.
  const answer = await server.fetch(new Request('http://x/_fyrqo/ready', { method: 'HEAD' }))
  expect([answer.status, answer.headers.get('cache-control')]).toEqual([503, 'no-store'])
})

test('one runs at a time, for all who ask', async () => {
  let runs = 0
  let end = (): void => {}
  const server = serverOf({
    ready() {
      runs++
      return new Promise<void>((resolve) => {
        end = resolve
      })
    },
  })
  const all = Array.from({ length: 50 }, () => ask(server))
  await Bun.sleep(1)
  end()
  for (const answer of await Promise.all(all)) expect(answer).toEqual(READY)
  expect(runs).toBe(1)
})

test('one that never ends: 503 after the timeout, then at once, and none starts beside it', async () => {
  let runs = 0
  let stuck = true
  const server = serverOf({
    ready() {
      runs++
      if (stuck) return never()
    },
  })
  const started = performance.now()
  expect(await ask(server)).toEqual(FAILED)
  expect(performance.now() - started).toBeGreaterThan(30)
  for (let i = 0; i < 50; i++) expect(await ask(server)).toEqual(FAILED)
  // The first one waited; the others did not.
  expect(performance.now() - started).toBeLessThan(300)
  expect(runs).toBe(1)
  expect(logged).toHaveLength(1)
  expect(logged[0]).toContain('no answer in 40 ms')
  // Ten times the timeout later it counts as lost.
  stuck = false
  await Bun.sleep(400)
  expect(await ask(server)).toEqual(READY)
  expect(runs).toBe(2)
})

test('one that ends late: the next one is asked at once', async () => {
  let slow = true
  const server = serverOf({ ready: () => (slow ? Bun.sleep(60) : undefined) })
  expect(await ask(server)).toEqual(FAILED)
  slow = false
  await Bun.sleep(40)
  expect(await ask(server)).toEqual(READY)
})

test('it is not asked before the app has started, nor once a stop has begun, and holds no stop up', async () => {
  let runs = 0
  let begin = (): void => {}
  const server = serverOf(
    {
      init: () =>
        new Promise<void>((resolve) => {
          begin = resolve
        }),
      onStop: () => {},
      ready: () => {
        runs++
        return never()
      },
    },
    { health: { timeout: 60_000 } },
  )
  expect(await ask(server)).toEqual([503, '{"status":"starting"}'])
  expect(runs).toBe(0)
  await server.start()
  begin()
  await Bun.sleep(1)
  const waiting = ask(server)
  await Bun.sleep(1)
  expect(runs).toBe(1)
  server.drain()
  expect(await waiting).toEqual([503, '{"status":"draining"}'])
  expect(await ask(server)).toEqual([503, '{"status":"draining"}'])
  await server.idle()
  expect(runs).toBe(1)
  expect(logged).toEqual([])
})

test('without `ready`, and at the health check, nothing changes', async () => {
  const plain = createServer(app({}), { health: true })
  const answer = await plain.fetch(new Request('http://x/_fyrqo/ready'))
  expect([answer.status, await answer.text(), [...answer.headers]]).toEqual([
    200,
    '{"status":"ready"}',
    [
      ['cache-control', 'no-store'],
      ['content-type', 'application/json;charset=utf-8'],
    ],
  ])
  const stuck = serverOf({ ready: never })
  const alive = await stuck.fetch(new Request('http://x/_fyrqo/health'))
  expect([alive.status, await alive.text()]).toEqual([200, '{"status":"ok"}'])
})

describe('a check', () => {
  test('an answer that comes after its time changes nothing for the next one', async () => {
    const changes: unknown[] = []
    const answers = [Bun.sleep(30).then(() => 'late'), Promise.resolve('in time')]
    const check = new Check(
      async () => answers.shift(),
      10,
      20,
      (failed) => changes.push(failed ? String(failed.error) : 'works'),
    )
    expect(await check.answer()).toBeUndefined()
    await Bun.sleep(12)
    // The first one counts as lost by now, and still ends beside the second.
    expect(await check.answer()).toEqual({ value: 'in time' })
    await Bun.sleep(20)
    expect(changes).toEqual(['Error: no answer in 10 ms', 'works'])
  })
})
