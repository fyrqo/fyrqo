/**
 * `server.limits.requests` and `server.limits.connections` (RFC 0045): what counts, who waits, who is refused. The same
 * cases as `crates/fyrqo-server/tests/limits.rs`.
 */
import { describe, expect, test } from 'bun:test'
import { Capacity } from '../../src/serve/capacity.ts'
import { createServer } from '../../src/serve/server.ts'
import type { ServeOptions } from '../../src/serve/types.ts'
import { SocketShim } from '../../src/serve/websocket.ts'

const ask = (path: string, init?: RequestInit): Request => new Request(`http://x${path}`, init)

/** A promise and what settles it. */
function gate(): { open: () => void; opened: Promise<void> } {
  let open = (): void => {}
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  return { open, opened }
}

/** Lets what is ready run. */
const turn = (ms = 5): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** One request at once; `/held` runs until `hold.open()`. `ran` has the paths the app has seen. */
function limited(options: ServeOptions = {}) {
  const hold = gate()
  const ran: string[] = []
  const server = createServer(
    async (request, platform) => {
      const { pathname } = new URL(request.url)
      ran.push(pathname)
      if (pathname === '/held') await hold.opened
      if (pathname === '/upload')
        return new Response(String((await request.arrayBuffer()).byteLength))
      if (pathname === '/stream' || pathname === '/events') {
        const type = pathname === '/events' ? 'text/event-stream' : 'text/plain'
        // Never ends by itself.
        const body = new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode('a')) })
        return new Response(body, { headers: { 'content-type': type } })
      }
      if (pathname === '/socket') {
        const upgrade = platform.ctx.upgradeWebSocket
        if (upgrade) return upgrade(request).response
      }
      return new Response('done')
    },
    { reserve: 0, health: true, ...options, limits: { requests: 1, ...options.limits } },
  )
  return { server, hold, ran }
}

describe('limits.requests', () => {
  test('one more waits in the queue, past that the busy 503; health answers at once', async () => {
    const { server, hold, ran } = limited({ queue: 1 })
    const first = server.fetch(ask('/held'))
    const second = server.fetch(ask('/b'))
    await turn()
    expect(ran).toEqual(['/held'])
    const third = await server.fetch(ask('/c'))
    expect(third.status).toBe(503)
    expect(third.headers.get('retry-after')).toBe('1')
    for (const path of ['/_fyrqo/health', '/_fyrqo/ready'])
      expect((await server.fetch(ask(path))).status).toBe(200)
    hold.open()
    expect([await (await first).text(), await (await second).text()]).toEqual(['done', 'done'])
    expect(ran).toEqual(['/held', '/b'])
  })

  test('without a queue the next one is refused at once', async () => {
    const { server, hold } = limited({ queue: 0 })
    const first = server.fetch(ask('/held'))
    expect((await server.fetch(ask('/b'))).status).toBe(503)
    hold.open()
    await first
    expect((await server.fetch(ask('/b'))).status).toBe(200)
  })

  test('an answer that streams, an event stream and an open WebSocket hold no place', async () => {
    const { server } = limited({ queue: 0 })
    for (const path of ['/stream', '/events']) {
      const answer = await server.fetch(ask(path))
      expect(answer.status).toBe(200)
      expect((await server.fetch(ask('/b'))).status).toBe(200)
      await answer.body?.cancel()
    }
    const upgraded = new Response(null)
    await server.fetch(ask('/socket'), {
      upgradeWebSocket: () => ({
        socket: new SocketShim(),
        response: upgraded,
      }),
    })
    expect((await server.fetch(ask('/b'))).status).toBe(200)
  })

  test('an upload that the app reads holds its place until it is there', async () => {
    const { server } = limited({ queue: 0 })
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
    const writer = writable.getWriter()
    const upload = server.fetch(ask('/upload', { method: 'POST', body: readable }))
    await writer.write(new Uint8Array(3))
    expect((await server.fetch(ask('/b'))).status).toBe(503)
    await writer.close()
    expect(await (await upload).text()).toBe('3')
    expect((await server.fetch(ask('/b'))).status).toBe(200)
  })

  test('who leaves while waiting gives the place in the queue to another, and nothing runs', async () => {
    const { server, hold, ran } = limited({ queue: 1 })
    const first = server.fetch(ask('/held'))
    const leaves = new AbortController()
    const second = server.fetch(ask('/left', { signal: leaves.signal }))
    await turn()
    leaves.abort()
    expect((await second).status).toBe(499)
    const third = server.fetch(ask('/c'))
    hold.open()
    expect((await third).status).toBe(200)
    await first
    expect(ran).toEqual(['/held', '/c'])
  })

  test('at a stop who waits still runs; for a place that never comes nobody waits past the grace', async () => {
    const one = limited()
    const first = one.server.fetch(ask('/held'))
    const second = one.server.fetch(ask('/b'))
    one.server.drain()
    one.hold.open()
    await one.server.idle()
    expect([(await first).status, (await second).status]).toEqual([200, 200])

    const stuck = limited()
    void stuck.server.fetch(ask('/held'))
    const waits = stuck.server.fetch(ask('/b'))
    stuck.server.drain()
    await stuck.server.stop(50)
    const refused = await waits
    expect([refused.status, refused.headers.get('connection')]).toEqual([503, 'close'])
    expect((await stuck.server.fetch(ask('/late'))).status).toBe(503)
    expect(stuck.ran).toEqual(['/held'])
    stuck.hold.open()
  })

  test('0 and no option are no limit', async () => {
    for (const limits of [{ requests: 0 }, {}]) {
      const { server, hold, ran } = limited({ queue: 0, limits: { requests: 0, ...limits } })
      const all = Array.from({ length: 200 }, () => server.fetch(ask('/held')))
      await turn()
      expect(ran.length).toBe(200)
      hold.open()
      for (const answer of all) expect((await answer).status).toBe(200)
    }
  })

  test('the limit that follows the CPU never goes past it, and holds below it', async () => {
    const c = new Capacity(0.1, 100, 10)
    for (let i = 0; i < 10; i++) expect(c.admit()).toBe(true)
    const waits = c.admit()
    expect(waits).toBeInstanceOf(Promise)
    c.adjust(1)
    expect(c.limit).toBe(9)
    c.adjust(0.1)
    expect(c.limit).toBe(10)
    c.release()
    expect(await waits).toBe(true)
    c.adjust(0.1)
    c.setLimit(50)
    expect(c.limit).toBe(10)
  })

  test('with requests always waiting, a loop that is on time again starts them as before', async () => {
    const c = new Capacity(0.1, 100, 2)
    c.adjust(1 / 16, 1, 101)
    const all = Promise.all(
      Array.from({ length: 6 }, async () => {
        expect(await c.admit()).toBe(true)
        await turn(1)
        c.release()
      }),
    )
    expect(c.running).toBe(0)
    c.adjust(1 / 16, 0.5, 0)
    // No turn of the loop between them.
    expect(c.running).toBe(2)
    await all
  })
})
