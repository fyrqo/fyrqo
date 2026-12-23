/** What fails with nobody there to hear of it, on real servers of each runtime: the log and `handleError` tell of it. */
import { afterAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { endProcesses, RUNTIMES, serveProcess, until } from './processes.ts'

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

const EXPORTS = app(`{
  '/export': () => {
    let row = 0
    const body = new ReadableStream({
      async pull(controller) {
        await sleep(20)
        if (++row > 2) throw new Error('the database is gone')
        controller.enqueue(new TextEncoder().encode('row ' + row + '\\n'))
      },
    })
    return new Response(body, { headers: { 'content-type': 'text/csv' } })
  },
  '/endless': (ctx) => {
    const body = new ReadableStream({
      async pull(controller) {
        await sleep(20)
        controller.enqueue(new TextEncoder().encode('row\\n'))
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
    const heard = (): string[] => server.log().match(/^heard .*$/gm) ?? []
    expect(await until(() => heard().length > 0, 5000)).toBe(true)
    // One that leaves is no failure.
    const visitor = new AbortController()
    const endless = await fetch(`${server.url}/endless`, { signal: visitor.signal })
    await endless.body?.getReader().read()
    visitor.abort()
    expect(await until(() => server.log().includes('the visitor left'), 5000)).toBe(true)
    expect(heard()).toEqual([`heard stream 200 /export ${id} Error: the database is gone`])
    expect(server.log()).toContain(`[fyrqo] an answer broke off half-way (request ${id}): Error: `)
    // A text is as it was: on Bun and Deno it says how long it is.
    const text = await fetch(`${server.url}/text`)
    expect(text.headers.get('content-length')).toBe(runtime === 'node' ? null : '3')
    expect(await text.text()).toBe('a,b')
  }, 30_000)
})
