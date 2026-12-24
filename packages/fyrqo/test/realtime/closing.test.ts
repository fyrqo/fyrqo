/** `close()` over WebSocket and SSE, against the real server. (WebTransport: webtransport.test.ts.) */
import { afterEach, beforeEach, expect, jest, test } from 'bun:test'
import { REALTIME_CLOSE_TIMEOUT } from '#config/defaults'
import { s } from '#openapi'
import { bunUpgrader, bunWebSocket } from '#serve/bun'
import { createHandler } from '#server'
import { type Conn, channel, connect, resetChannels, type State } from '../../src/realtime/index.ts'

const chat = channel({ client: { say: s.string() }, server: { news: s.string() } })

/** What the channel saw. */
let log: string[] = []
/** How long a POST is on its way to the server. */
let slowPost = 0
let server: ReturnType<typeof serve>

function serve() {
  const app = createHandler({
    routes: [],
    manifest: { islands: {}, loader: '' },
    channels: {
      chat: {
        contract: chat,
        join(conn: Conn) {
          log.push('joined')
          setTimeout(() => conn.emit('news', 'for a visitor who is there'), 20)
        },
        say(_conn: Conn, text: string) {
          log.push(text)
        },
        leave() {
          log.push('left')
        },
      },
    },
  })
  return Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request, srv) {
      if (request.method === 'POST') await Bun.sleep(slowPost)
      return app(request, { upgradeWebSocket: bunUpgrader(srv, request) })
    },
    websocket: bunWebSocket,
  })
}

beforeEach(() => {
  log = []
  slowPost = 0
  server = serve()
})
afterEach(async () => {
  await server.stop(true)
  resetChannels()
})

const until = async (done: () => boolean) => {
  for (let i = 0; i < 400 && !done(); i++) await Bun.sleep(5)
}

for (const transport of ['websocket', 'sse'] as const) {
  test(`${transport}: a connection closed before it is open leaves nobody behind`, async () => {
    const states: State[] = []
    const heard: string[] = []
    for (const wait of [0, 1, 3]) {
      const c = connect<typeof chat>('chat', { baseUrl: server.url.origin, transport })
      c.onState((state) => states.push(state))
      c.on('news', (text) => heard.push(text))
      if (wait) await Bun.sleep(wait)
      const before = states.length
      c.close()
      expect(states.slice(before)).toEqual(['closed'])
      await Bun.sleep(60)
      expect([c.state, c.id]).toEqual(['closed', null])
      // Its end is told once, and nothing comes after it.
      expect(states.slice(before)).toEqual(['closed'])
    }
    expect(heard).toEqual([])
    expect(log.filter((line) => line === 'joined')).toHaveLength(
      log.filter((line) => line === 'left').length,
    )
  })

  test(`${transport}: what was sent just before close() arrives, and then the session ends`, async () => {
    slowPost = 30
    const c = connect<typeof chat>('chat', { baseUrl: server.url.origin, transport })
    await until(() => c.state === 'open')
    const said = Array.from({ length: 20 }, (_, i) => `message ${i}`)
    for (const text of said) c.emit('say', text)
    c.close()
    c.emit('say', 'late')
    await until(() => log.includes('left'))
    expect(log.at(0)).toBe('joined')
    expect(log.at(-1)).toBe('left')
    expect(log.slice(1, -1).sort()).toEqual(said.sort())
  })
}

test('a WebSocket that reports its end inside close(), as Node does, is not followed by SSE', async () => {
  const real = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket }
  let requests = 0
  class Connecting {
    onclose: ((event: { code: number }) => void) | null = null
    close(): void {
      this.onclose?.({ code: 1006 })
    }
  }
  Object.assign(globalThis, {
    WebSocket: Connecting,
    async fetch() {
      requests++
      return new Response(null, { status: 503 })
    },
  })
  try {
    const c = connect<typeof chat>('chat', { baseUrl: server.url.origin })
    c.close()
    await Bun.sleep(10)
    expect([c.state, requests]).toEqual(['closed', 0])
  } finally {
    Object.assign(globalThis, real)
  }
})

test('sse: a server that answers no more of the last messages is left at the deadline', async () => {
  const real = globalThis.fetch
  let ended = false
  const answers: ((response: Response) => void)[] = []
  globalThis.fetch = Object.assign(
    async (_url: string | URL | Request, init?: RequestInit) => {
      init?.signal?.addEventListener('abort', () => {
        ended = true
      })
      if (init?.method === 'POST') return new Promise<Response>((resolve) => answers.push(resolve))
      return new Response(
        new ReadableStream({
          start: (events) =>
            events.enqueue(
              new TextEncoder().encode('data: {"t":"hello","id":"a","token":"b"}\n\n'),
            ),
        }),
      )
    },
    { preconnect: real.preconnect },
  )
  jest.useFakeTimers()
  try {
    const settled = async () => {
      for (let i = 0; i < 50; i++) await Promise.resolve()
    }
    const c = connect<typeof chat>('chat', { baseUrl: 'https://test.invalid', transport: 'sse' })
    c.emit('say', 'one')
    await settled()
    expect(c.state).toBe('open')
    // It waits for the answer to the one before.
    c.emit('say', 'two')
    c.close()
    await settled()
    expect(answers).toHaveLength(1)
    jest.advanceTimersByTime(REALTIME_CLOSE_TIMEOUT - 1)
    // It is slow, and still there: the time starts again.
    answers[0]?.(new Response(null, { status: 204 }))
    await settled()
    expect(answers).toHaveLength(2)
    jest.advanceTimersByTime(REALTIME_CLOSE_TIMEOUT - 1)
    expect(ended).toBe(false)
    jest.advanceTimersByTime(1)
    expect(ended).toBe(true)
  } finally {
    jest.useRealTimers()
    globalThis.fetch = real
  }
})
