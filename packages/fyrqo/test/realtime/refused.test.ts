/** `connect()` when the server refuses it, falls silent or is slow, and when the app's own functions throw. */
import { afterEach, beforeEach, expect, jest, test } from 'bun:test'
import { REALTIME_HANDSHAKE_TIMEOUT } from '#config/defaults'
import { s } from '#openapi'
import { bunUpgrader, bunWebSocket } from '#serve/bun'
import { createHandler } from '#server'
import {
  type Conn,
  type ConnectOptions,
  channel,
  connect,
  resetChannels,
  type State,
} from '../../src/realtime/index.ts'
import { SocketShim } from '../../src/serve/websocket.ts'
import { leavePage } from '../store/as-server.ts'

const chat = channel({
  client: { say: s.string(), fail: s.string() },
  server: { news: s.string() },
  rpc: { ask: { input: s.string(), output: s.string() } },
})

const until = async (done: () => boolean) => {
  for (let i = 0; i < 600 && !done(); i++) await Bun.sleep(5)
}

let signedIn = false
/** The requests that opened a connection. */
let opened: string[] = []
let said: string[] = []
/** The lines of each POST. */
let posts: string[][] = []
/** The first one is on its way until then. */
let arrives: Promise<void> | undefined
let server: ReturnType<typeof serve>

function serve() {
  const app = createHandler({
    routes: [],
    manifest: { islands: {}, loader: '' },
    channels: {
      chat: {
        contract: chat,
        join() {
          if (!signedIn)
            throw Object.assign(new Error('Sign in'), { status: 401, message: 'Sign in' })
        },
        say: (conn: Conn, text: string) => {
          said.push(text)
          conn.emit('news', text)
        },
        ask: async (_conn: Conn, text: string) => text.toUpperCase(),
      },
    },
  })
  return Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request, srv) {
      if (request.method === 'GET') opened.push(request.headers.get('upgrade') ?? 'sse')
      else {
        posts.push((await request.clone().text()).split('\n'))
        if (posts.length === 1) await arrives
      }
      return app(request, { upgradeWebSocket: bunUpgrader(srv, request) })
    },
    websocket: bunWebSocket,
  })
}

const real = { fetch: globalThis.fetch }
/** A refused connection asks again when the page changes: none of these is to hear of the pages of another test. */
let back = () => {}

beforeEach(() => {
  back = leavePage()
  signedIn = false
  opened = []
  said = []
  posts = []
  arrives = undefined
  server = serve()
})
afterEach(async () => {
  Object.assign(globalThis, real)
  back()
  await server.stop(true)
  resetChannels()
})

test('nobody reads the headers of a request that has become a WebSocket: Deno refuses that', async () => {
  const app = createHandler({
    routes: [],
    manifest: { islands: {}, loader: '' },
    options: { trustedOrigins: ['https://app.example'] },
    channels: { chat: { contract: chat } },
  })
  const headers = { connection: 'Upgrade', upgrade: 'websocket', origin: 'https://app.example' }
  const request = new Request('https://site.example/_fyrqo/ch/chat', { headers })
  const opening = await app(request, {
    upgradeWebSocket: () => {
      Object.defineProperty(request, 'headers', {
        get: () => {
          throw new TypeError('request closed')
        },
      })
      return { socket: new SocketShim(), response: new Response(null, { status: 101 }) }
    },
  })
  expect(opening.status).toBe(101)
})

const problem = { type: 'about:blank', title: 'Unauthorized', status: 401, detail: 'Sign in' }

test('a connection the server refuses is not asked for again, and the app is told why', async () => {
  Object.assign(globalThis, { document: new EventTarget() })
  const c = connect<typeof chat>('chat', { baseUrl: server.url.origin, reconnect: { min: 1 } })
  const states: State[] = []
  const errors: unknown[] = []
  c.onState((state) => states.push(state))
  c.onError((problem) => errors.push(problem))
  const early = c.rpc.ask('hello').catch((e) => e.problem)
  await until(() => c.state === 'closed')
  // The browser tells nobody why a WebSocket was refused, so SSE asked too.
  expect(opened).toEqual(['websocket', 'sse'])
  expect(states).toEqual(['closed'])
  expect(errors).toEqual([problem])
  expect(await early).toEqual(problem)
  expect(await c.rpc.ask('hello').catch((e) => e.problem)).toEqual(problem)
  await Bun.sleep(30)
  expect(opened).toHaveLength(2)

  // The visitor signs in, and the client router shows the next page.
  signedIn = true
  document.dispatchEvent(new Event('fyrqo:navigate-end'))
  await until(() => c.state === 'open')
  expect([c.transport, await c.rpc.ask('hello')]).toEqual(['websocket', 'HELLO'])
  expect(errors).toHaveLength(1)
  c.close()
})

test.each<[string, ConnectOptions, boolean]>([
  ['that was closed', {}, true],
  ['of a client that does not reconnect', { reconnect: false }, false],
])(
  'a refused connection %s does not come back with the next page',
  async (_name, options, close) => {
    Object.assign(globalThis, { document: new EventTarget() })
    const baseUrl = server.url.origin
    const c = connect<typeof chat>('chat', { ...options, baseUrl, transport: 'sse' })
    await until(() => c.state === 'closed')
    if (close) c.close()
    signedIn = true
    document.dispatchEvent(new Event('fyrqo:navigate-end'))
    await Bun.sleep(20)
    expect([c.state, opened]).toEqual(['closed', ['sse']])
  },
)

for (const status of [400, 408, 425, 426, 429, 500, 503]) {
  test(`a ${status} is not a refusal: the client asks again`, async () => {
    let asked = 0
    Object.assign(globalThis, {
      fetch: async () => {
        asked++
        return new Response(null, { status })
      },
    })
    const c = connect<typeof chat>('chat', {
      baseUrl: server.url.origin,
      transport: 'sse',
      reconnect: { min: 1, max: 1 },
    })
    await until(() => asked > 2)
    expect(asked).toBeGreaterThan(2)
    expect(c.state).toBe('connecting')
    c.close()
  })
}

test('a host without channels (501) is asked once', async () => {
  let asked = 0
  Object.assign(globalThis, {
    fetch: async () => {
      asked++
      return Response.json({ title: 'Not Implemented', detail: 'Another host' }, { status: 501 })
    },
  })
  const c = connect<typeof chat>('chat', {
    baseUrl: server.url.origin,
    transport: 'sse',
    reconnect: { min: 1, max: 1 },
  })
  const errors: unknown[] = []
  c.onError((problem) => errors.push(problem))
  await until(() => c.state === 'closed')
  await Bun.sleep(20)
  expect(asked).toBe(1)
  expect(errors).toEqual([
    { type: 'about:blank', title: 'Not Implemented', status: 501, detail: 'Another host' },
  ])
})

for (const transport of ['websocket', 'sse'] as const) {
  test(`${transport}: a function of the app that throws stops neither the others nor the connection`, async () => {
    signedIn = true
    const uncaught: string[] = []
    const { queueMicrotask } = globalThis
    globalThis.queueMicrotask = (fn) =>
      queueMicrotask(() => {
        try {
          fn()
        } catch (error) {
          uncaught.push(String(error))
        }
      })
    try {
      const c = connect<typeof chat>('chat', { baseUrl: server.url.origin, transport })
      const news: string[] = []
      const states: State[] = []
      c.onState(() => {
        throw new Error('in onState')
      })
      c.onState((state) => states.push(state))
      c.on('news', () => {
        throw new Error('in on')
      })
      c.on('news', (text) => news.push(text))
      c.emit('say', 'one')
      c.emit('say', 'two')
      await until(() => news.length === 2)
      expect(news).toEqual(['one', 'two'])
      expect(states).toEqual(['open'])
      expect(opened).toHaveLength(1)
      await until(() => uncaught.length === 3)
      expect(uncaught).toEqual(['Error: in onState', 'Error: in on', 'Error: in on'])
      c.close()
      await until(() => uncaught.length === 4)
    } finally {
      globalThis.queueMicrotask = queueMicrotask
    }
  })

  test(`${transport}: messages arrive in the order they were sent, also the last ones`, async () => {
    signedIn = true
    // A long message takes longer than a short one.
    const long = Promise.withResolvers<void>()
    arrives = long.promise
    const c = connect<typeof chat>('chat', { baseUrl: server.url.origin, transport })
    const first = 'x'.repeat(60_000)
    c.emit('say', first)
    await until(() => (transport === 'sse' ? posts.length === 1 : c.state === 'open'))
    const later = Array.from({ length: 30 }, (_, i) => `${i}`)
    for (const text of later) {
      c.emit('say', text)
      if (Number(text) % 10 === 0) await Bun.sleep(1)
    }
    c.close()
    long.resolve()
    await until(() => said.length > later.length)
    expect(said).toEqual([first, ...later])
    if (transport === 'websocket') return
    // The short ones waited for the long one, and then went together.
    expect(posts.map((lines) => lines.length)).toEqual([1, 30])
  })
}

test('sse: what is too much for one request goes in several', async () => {
  signedIn = true
  const c = connect<typeof chat>('chat', { baseUrl: server.url.origin, transport: 'sse' })
  await until(() => c.state === 'open')
  const texts = Array.from({ length: 5 }, (_, i) => `${i}`.repeat(40_000))
  for (const text of texts) c.emit('say', text)
  await until(() => said.length === texts.length)
  expect(said).toEqual(texts)
  expect(posts.map((lines) => lines.length)).toEqual([1, 1, 1, 1, 1])
  c.close()
})

/** A WebSocket of a network that takes everything and says nothing. */
class Silent {
  static all: Silent[] = []
  readyState = 0
  closed = false
  sent: string[] = []
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: ((event: { code: number }) => void) | null = null
  constructor(readonly url: string) {
    Silent.all.push(this)
  }
  open(): void {
    this.readyState = 1
    this.onopen?.()
    this.say('{"t":"hello","id":"a"}')
  }
  say(data: string): void {
    this.onmessage?.({ data })
  }
  send(text: string): void {
    this.sent.push(text)
  }
  close(): void {
    this.closed = true
  }
}

/** Runs `work` with a silent network, on a clock of the test's. */
async function silently(work: (settled: () => Promise<void>, requests: string[]) => Promise<void>) {
  const before = { WebSocket: globalThis.WebSocket }
  const requests: string[] = []
  Silent.all = []
  Object.assign(globalThis, {
    WebSocket: Silent,
    fetch: async (_url: string, init?: RequestInit) => {
      requests.push(init?.method ?? 'GET')
      const stream = new ReadableStream({
        start(events) {
          const hello = 'data: {"t":"hello","id":"b","token":"t","heartbeat":1000}\n\n'
          events.enqueue(new TextEncoder().encode(hello))
          init?.signal?.addEventListener('abort', () => events.error(init.signal?.reason))
        },
      })
      return new Response(stream)
    },
  })
  jest.useFakeTimers()
  try {
    await work(async () => {
      for (let i = 0; i < 60; i++) await Promise.resolve()
    }, requests)
  } finally {
    jest.useRealTimers()
    Object.assign(globalThis, before)
  }
}

test('a WebSocket that never opens gives way to SSE', async () => {
  await silently(async (settled, requests) => {
    const c = connect<typeof chat>('chat', { baseUrl: 'https://test.invalid' })
    jest.advanceTimersByTime(REALTIME_HANDSHAKE_TIMEOUT - 1)
    await settled()
    expect([Silent.all[0]?.closed, requests]).toEqual([false, []])
    jest.advanceTimersByTime(1)
    await settled()
    expect([Silent.all[0]?.closed, c.state, c.transport]).toEqual([true, 'open', 'sse'])
    // Its late end is that of a connection nobody uses any more.
    Silent.all[0]?.onclose?.({ code: 1006 })
    await settled()
    expect([c.state, requests]).toEqual(['open', ['GET']])
    c.close()
  })
})

test('a WebSocket has all the time it needs where the server has no SSE', async () => {
  await silently(async (settled) => {
    let asked = 0
    Object.assign(globalThis, {
      fetch: async () => {
        asked++
        return new Response(null, { status: 400 })
      },
    })
    const c = connect<typeof chat>('chat', {
      baseUrl: 'https://test.invalid',
      reconnect: { min: 10, max: 10 },
    })
    // Its `join` takes three times as long as a client waits for a WebSocket.
    for (let i = 0; i < 3 && c.state !== 'open'; i++) {
      const socket = Silent.all.at(-1)
      jest.advanceTimersByTime(REALTIME_HANDSHAKE_TIMEOUT * 3)
      if (!socket?.closed) socket?.open()
      await settled()
      jest.advanceTimersByTime(10)
    }
    expect([c.state, c.transport, asked]).toEqual(['open', 'websocket', 1])
    c.close()
  })
})

test('with `transport: websocket` there is nothing to give way to', async () => {
  await silently(async (settled, requests) => {
    const c = connect<typeof chat>('chat', {
      baseUrl: 'https://test.invalid',
      transport: 'websocket',
    })
    jest.advanceTimersByTime(REALTIME_HANDSHAKE_TIMEOUT * 3)
    await settled()
    expect([Silent.all.length, Silent.all[0]?.closed, requests]).toEqual([1, false, []])
    c.close()
  })
})

test('a WebSocket whose network died is opened again, and one that answers is kept', async () => {
  await silently(async (settled) => {
    const c = connect<typeof chat>('chat', {
      baseUrl: 'https://test.invalid',
      heartbeat: 1000,
      reconnect: { min: 10 },
    })
    const [first] = Silent.all
    if (!first) throw new Error('no connection')
    first.open()
    for (let i = 0; i < 5; i++) {
      jest.advanceTimersByTime(1000)
      expect(first.sent).toHaveLength(i + 1)
      first.say('{"t":"pong"}')
    }
    expect([c.state, first.closed]).toEqual(['open', false])
    jest.advanceTimersByTime(2000)
    expect([c.state, first.closed]).toEqual(['connecting', true])
    jest.advanceTimersByTime(10)
    await settled()
    expect(Silent.all).toHaveLength(2)
    // The system reports the end of the first one minutes later.
    Silent.all[1]?.open()
    first.onclose?.({ code: 1006 })
    expect(c.state).toBe('open')
    c.close()
  })
})

test('a message that is on its way for longer than a ping may go unanswered arrives in the end', async () => {
  await silently(async (settled) => {
    const c = connect<typeof chat>('chat', {
      baseUrl: 'https://test.invalid',
      heartbeat: 1000,
      reconnect: { min: 10, max: 10 },
    })
    let boards = 0
    c.on('news', () => boards++)
    let socket: Silent | undefined
    // Each connection brings the same board, and a slow network needs 3.5 s for it. The page does not see it coming.
    for (let i = 0; i < 5 && !boards; i++) {
      socket = Silent.all.at(-1)
      socket?.open()
      jest.advanceTimersByTime(3500)
      if (!socket?.closed) socket?.say('{"t":"emit","e":"news","d":"a board"}')
      await settled()
    }
    expect([boards, Silent.all.length, c.state]).toEqual([1, 3, 'open'])
    // A ping that is answered in time shows that the network is fast: the next silence is noticed at once.
    jest.advanceTimersByTime(1000)
    socket?.say('{"t":"pong"}')
    jest.advanceTimersByTime(1499)
    expect(c.state).toBe('open')
    jest.advanceTimersByTime(1)
    expect(c.state).toBe('connecting')
    c.close()
  })
})

test('an SSE stream that says nothing for two of its heartbeats is opened again', async () => {
  await silently(async (settled, requests) => {
    const c = connect<typeof chat>('chat', {
      baseUrl: 'https://test.invalid',
      transport: 'sse',
      reconnect: { min: 10 },
    })
    await settled()
    expect(c.state).toBe('open')
    jest.advanceTimersByTime(1999)
    await settled()
    expect(c.state).toBe('open')
    jest.advanceTimersByTime(1)
    await settled()
    expect(c.state).toBe('connecting')
    jest.advanceTimersByTime(10)
    await settled()
    expect([c.state, requests]).toEqual(['open', ['GET', 'GET']])
    c.close()
  })
})
