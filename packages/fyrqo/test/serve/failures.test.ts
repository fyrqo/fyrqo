/** What fails with nobody there to hear of it, on real servers of each runtime: the log and `handleError` tell of it. */
import { afterAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { endProcesses, RUNTIMES, type ServerProcess, serveProcess, until } from './processes.ts'

afterAll(endProcesses)

const handler = JSON.stringify(join(import.meta.dir, '../../src/server/handler.ts'))

/** An app whose endpoints answer what `routes` says. `handleError` writes a line `heard …` for each of its calls. */
const app = (routes: string): string => `await (async () => {
  const { createHandler } = await import(${handler})
  const endpoints = ${routes}
  return createHandler({
    manifest: { islands: {}, loader: '' },
    hooks: {
      handleError: ({ error, ctx, where, status }) =>
        console.log(['heard', where, status, ctx.route.id, ctx.requestId, String(error)].join(' ')),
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
    // A text is as it was: on Bun and Deno it says how long it is.
    const text = await fetch(`${server.url}/text`)
    expect(text.headers.get('content-length')).toBe(runtime === 'node' ? null : '3')
    expect(await text.text()).toBe('a,b')
  }, 30_000)
})

const UNCAUGHT = app(`{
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
}`)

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
