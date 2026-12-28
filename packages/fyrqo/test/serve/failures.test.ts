/** What fails with nobody there to hear of it, on real servers of each runtime: the log and `handleError` tell of it. */
import { afterAll, describe, expect, jest, spyOn, test } from 'bun:test'
import { join } from 'node:path'
import { UNCAUGHT_TOLD, UNCAUGHT_WINDOW } from '#config/defaults-hosts'
import { hearFailures } from '../../src/serve/failures.ts'
import { endProcesses, RUNTIMES, type ServerProcess, serveProcess, until } from './processes.ts'

afterAll(endProcesses)

const handler = JSON.stringify(join(import.meta.dir, '../../src/server/handler.ts'))

/**
 * An app whose endpoints answer what `routes` says. `handleError` writes a line `heard …` for each of its calls, and
 * goes on with `report`. `first` runs as the app's own code does, before the server is there.
 */
const app = (routes: string, { report = '', first = '' } = {}): string => `await (async () => {
  const { createHandler } = await import(${handler})
  const endpoints = ${routes}
  ${first}
  return createHandler({
    manifest: { islands: {}, loader: '' },
    hooks: {
      handleError: ({ error, ctx, where, status }) => {
        console.log(['heard', where, status, ctx.route.id, ctx.requestId, String(error)].join(' '))
        ${report}
      },
    },
    routes: Object.entries(endpoints).map(([id, GET]) => ({
      id,
      pattern: id,
      segments: [{ kind: 'static', value: id.slice(1) }],
      layouts: [],
      endpoint: { GET },
    })),
  })
})()`

const heard = (server: ServerProcess): string[] => server.log().match(/^heard .*$/gm) ?? []

const EXPORTS = app(`{
  '/export': () => {
    let row = 0
    const body = new ReadableStream({
      async pull(controller) {
        await sleep(20)
        if (++row > 2) throw new Error('the database is gone')
        controller.enqueue(new TextEncoder().encode('row ' + row + '\\\\n'))
      },
    })
    return new Response(body, { headers: { 'content-type': 'text/csv' } })
  },
  '/endless': () => {
    const body = new ReadableStream({
      async pull(controller) {
        await sleep(20)
        controller.enqueue(new TextEncoder().encode('row\\\\n'))
      },
      cancel: () => console.log('the visitor left'),
    })
    return new Response(body)
  },
  '/text': () => new Response('a,b', { headers: { 'content-type': 'text/csv' } }),
  '/generated': () => new Response((async function* () {
    yield new TextEncoder().encode('first')
    await sleep(60_000)
  })()),
}`)

describe.each([...RUNTIMES])("an endpoint's own stream on %s", (runtime) => {
  test('that breaks half-way is told to handleError once, with its request', async () => {
    const server = await serveProcess(runtime, EXPORTS, { workers: 1, requestId: true })
    expect((await server.pids(1)).size).toBe(1)
    const answer = await fetch(`${server.url}/export`)
    const id = answer.headers.get('x-request-id')
    expect([answer.status, id?.length]).toEqual([200, 36])
    // The visitor sees that the file is not whole.
    expect(answer.text()).rejects.toThrow()
    expect(await until(() => heard(server).length > 0, 5000)).toBe(true)
    // One that leaves is no failure.
    const visitor = new AbortController()
    const endless = await fetch(`${server.url}/endless`, { signal: visitor.signal })
    await endless.body?.getReader().read()
    visitor.abort()
    expect(await until(() => server.log().includes('the visitor left'), 5000)).toBe(true)
    expect(heard(server)).toEqual([`heard stream 200 /export ${id} Error: the database is gone`])
    expect(server.log()).toContain(`[fyrqo] an answer broke off half-way (request ${id}): Error: `)
    // A text says how long it is.
    const text = await fetch(`${server.url}/text`)
    expect(text.headers.get('content-length')).toBe('3')
    expect(await text.text()).toBe('a,b')
    // What a generator makes goes out as it is made, never first when all of it is there.
    const leaving = new AbortController()
    const generated = await fetch(`${server.url}/generated`, {
      signal: AbortSignal.any([leaving.signal, AbortSignal.timeout(5000)]),
    })
    const first = await generated.body?.getReader().read()
    expect(new TextDecoder().decode(first?.value)).toBe('first')
    leaving.abort()
  }, 30_000)
})

const FAILING = `{
  '/audit': (ctx) => {
    // A call that nobody awaits, to a service that is away.
    void sleep(20).then(() => { throw new Error('the audit service is away') })
    return new Response(ctx.requestId)
  },
  '/slow': async () => {
    await sleep(400)
    return new Response('finished')
  },
  '/break': async (ctx) => {
    // With threads on Deno: the main one ends the process, so another one is to break.
    if (ctx.url.search && !globalThis.name) return new Response('not here')
    setTimeout(() => { throw new Error('the pool is broken') }, 50)
    await sleep(400)
    return new Response('finished')
  },
}`
const UNCAUGHT = app(FAILING)

/** Bun knows the request of such a promise since 1.5. */
const knows = (runtime: string): boolean =>
  runtime !== 'bun' || Bun.semver.satisfies(Bun.version, '>=1.5.0')

describe.each([...RUNTIMES])('what nobody caught on %s', (runtime) => {
  test('a promise that nobody awaits is told to handleError, and the server goes on', async () => {
    const server = await serveProcess(runtime, UNCAUGHT, { workers: 1 })
    const [pid] = await server.pids(1)
    const slow = fetch(`${server.url}/slow`)
    const id = await (await fetch(`${server.url}/audit`)).text()
    const what = '[fyrqo] a promise failed that nobody awaits'
    expect(await until(() => server.log().includes(what), 5000)).toBe(true)
    expect(await (await slow).text()).toBe('finished')
    expect([...(await server.pids(1))]).toEqual([pid ?? ''])
    if (!knows(runtime)) return
    expect(server.log()).toContain(`${what} (request ${id}): Error: the audit service is away`)
    const line = `heard background 200 /audit ${id} Error: the audit service is away`
    expect(heard(server)).toEqual([line])
  }, 30_000)

  test('what handleError itself leaves unawaited or deferred is only logged', async () => {
    // A reporter that is away. Told of that too, it would try again, and so on: here for twenty times at most.
    const report = `
        if (globalThis.reports = (globalThis.reports ?? 0) + 1, globalThis.reports > 20) return
        ctx.defer(() => { throw new Error('a deferred report') })
        void sleep(5).then(() => { throw new Error('a report that nobody awaits') })`
    const server = await serveProcess(runtime, app(FAILING, { report }), { workers: 1 })
    await server.pids(1)
    const id = await (await fetch(`${server.url}/audit`)).text()
    const last = '[fyrqo] a promise failed that nobody awaits'
    const own = knows(runtime)
      ? `${last} (request ${id}): Error: a report that nobody awaits`
      : last
    expect(await until(() => server.log().includes(own), 5000)).toBe(true)
    await Bun.sleep(100)
    expect(heard(server)).toHaveLength(knows(runtime) ? 1 : 0)
    expect(server.log().match(/: Error: a (deferred )?report/g) ?? []).toHaveLength(
      knows(runtime) ? 2 : 0,
    )
  }, 30_000)

  test('a call of the app that ends with its visitor is no failure', async () => {
    // A service that answers nobody.
    using silent = Bun.serve({ port: 0, fetch: () => new Promise<Response>(() => {}) })
    const routes = `{
  '/ask': async (ctx) => {
    const { signal } = ctx.request
    void fetch('${silent.url}', { signal })
    const left = new Promise((next) => signal.addEventListener('abort', next))
    console.log('asked')
    await left
    await sleep(50)
    console.log('the visitor left')
    return new Response()
  },
}`
    const server = await serveProcess(runtime, app(routes), { workers: 1 })
    await server.pids(1)
    const visitor = new AbortController()
    const answer = fetch(`${server.url}/ask`, { signal: visitor.signal }).catch(() => 'left')
    expect(await until(() => server.log().includes('asked'), 5000)).toBe(true)
    visitor.abort()
    expect(await answer).toBe('left')
    expect(await until(() => server.log().includes('the visitor left'), 5000)).toBe(true)
    expect(heard(server)).toEqual([])
    // Bun does not know the request of its own `fetch`, and so nobody can say it there.
    if (runtime !== 'bun') expect(server.log()).not.toContain('[fyrqo]')
  }, 30_000)

  test("the app's own listeners have these errors to themselves, and decide what becomes of the process", async () => {
    // A tracker of errors: it ends the process unless somebody else listens too.
    const first = `
  const alone = (event) => (process.listenerCount(event) === 1 ? 'alone' : 'not alone')
  process.once('unhandledRejection', (e) => console.log('own once', alone('unhandledRejection'), String(e)))
  process.on('uncaughtException', (e) => console.log('own', alone('uncaughtException'), String(e)))`
    const server = await serveProcess(runtime, app(FAILING, { first }), { workers: 1 })
    const before = await server.pids(1)
    await fetch(`${server.url}/audit`)
    const own = (): string[] => server.log().match(/^own .*$/gm) ?? []
    expect(await until(() => own().length === 1, 5000)).toBe(true)
    for (const count of [2, 3]) {
      expect(await (await fetch(`${server.url}/break`)).text()).toBe('finished')
      expect(await until(() => own().length === count, 5000)).toBe(true)
    }
    const broken = 'own alone Error: the pool is broken'
    expect(own().slice(1)).toEqual([broken, broken])
    expect(await server.pids(1)).toEqual(before)
    expect(heard(server)).toEqual([])
    expect(server.log()).not.toContain('[fyrqo]')
    // Its one call is over: from then on the server hears of them.
    await fetch(`${server.url}/audit`)
    expect(await until(() => server.log().includes('[fyrqo] a promise failed'), 5000)).toBe(true)
  }, 30_000)

  test('an error that a timer throws ends the server when its requests are done', async () => {
    const server = await serveProcess(runtime, UNCAUGHT, { workers: 1 })
    expect((await server.pids(1)).size).toBe(1)
    expect(await (await fetch(`${server.url}/break`)).text()).toBe('finished')
    // For whoever keeps the server running it has failed.
    expect(await server.exited).toBe(1)
    expect(server.log()).toMatch(
      /\[fyrqo\] an error that nobody caught.*: Error: the pool is broken/,
    )
    // Deno does not know the request of a timer's error.
    expect(heard(server)).toHaveLength(runtime === 'deno' ? 0 : 1)
  }, 30_000)

  test('with several workers another one takes the place of the one that ends', async () => {
    const server = await serveProcess(runtime, UNCAUGHT, { workers: 2 })
    const before = await server.pids(2)
    expect(before.size).toBe(2)
    const breaks = `${server.url}/break${runtime === 'deno' ? '?thread' : ''}`
    let answer = ''
    expect(
      await until(async () => {
        answer = await (await fetch(breaks, { headers: { connection: 'close' } })).text()
        return answer !== 'not here'
      }, 5000),
    ).toBe(true)
    expect(answer).toBe('finished')
    const another = runtime === 'deno' ? 'a worker thread failed: s' : 'stopped (1): s'
    expect(await until(() => server.log().includes(`${another}tarting another`), 5000)).toBe(true)
    // The other one is there all the time, and the new one comes.
    const known = new Set(before)
    expect(
      await until(async () => {
        for (const pid of await server.pids(1)) known.add(pid)
        return known.size === 3
      }, 10_000),
    ).toBe(true)
  }, 30_000)
})

test('a loop that fails each time fills no disk: a hundred errors in ten seconds, and how many more', () => {
  const said = spyOn(console, 'error').mockImplementation(() => {})
  jest.useFakeTimers()
  const stop = hearFailures({ server: undefined, end: async () => {} })
  const fail = (): unknown =>
    process.emit('unhandledRejection', new Error('the queue is away'), Promise.resolve())
  try {
    for (let i = 0; i < UNCAUGHT_TOLD + 150; i++) fail()
    expect(said).toHaveBeenCalledTimes(UNCAUGHT_TOLD)
    jest.advanceTimersByTime(UNCAUGHT_WINDOW)
    expect(String(said.mock.lastCall)).toStartWith('[fyrqo] 150 more errors')
    fail()
    jest.advanceTimersByTime(UNCAUGHT_WINDOW)
    expect(said).toHaveBeenCalledTimes(UNCAUGHT_TOLD + 2)
  } finally {
    stop()
    jest.useRealTimers()
    said.mockRestore()
  }
})
