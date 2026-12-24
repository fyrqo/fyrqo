/** The app closes connections (`conn.close(error(401))`): the client is told why, and `leave` runs once. */
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { memoryPubSub } from '#data'
import { s } from '#openapi'
import { bunUpgrader, bunWebSocket } from '#serve/bun'
import { type AppOptions, createHandler, error } from '#server'
import {
  acceptWebTransport,
  type ChannelModule,
  type Conn,
  type ConnectOptions,
  channel,
  connect,
  type IpcTransport,
  resetChannels,
  type State,
  webTransport,
} from '../../src/realtime/index.ts'
import { pubsubRelay } from '../../src/realtime/relay.ts'
import { Hub, open } from '../../src/realtime/server.ts'
import { SocketShim } from '../../src/serve/websocket.ts'

const chat = channel({
  client: { say: s.string(), out: s.string(), empty: s.string() },
  server: { news: s.string() },
  rpc: { quit: { input: s.string(), output: s.string() } },
})
const SIGNED_OUT = { type: 'about:blank', title: 'Unauthorized', status: 401, detail: 'Signed out' }
const END = JSON.stringify({ t: 'error', problem: SIGNED_OUT, end: true })

/** What the channel saw, and the requests that opened a connection. */
let log: string[] = []
let opened = 0
let server: ReturnType<typeof serve>

const mod: ChannelModule = {
  contract: chat,
  join: (conn: Conn) => conn.join('everybody'),
  say: (conn: Conn, text: string) => {
    log.push(text)
    conn.emit('news', text)
  },
  out: (conn: Conn) => {
    conn.close(error(401, 'Signed out'))
    // The connection is over: nobody hears this, and a second reason counts for nothing.
    conn.emit('news', 'after the end')
    conn.close(error(403, 'Again'))
  },
  empty: (conn: Conn, room: string) => conn.to(room).close(error(401, 'Signed out')),
  quit: async (conn: Conn, text: string) => {
    conn.close(error(401, 'Signed out'))
    return text
  },
  leave: (conn: Conn) => void log.push(`left, ${conn.presence('everybody').length} there`),
}

const handler = (options: AppOptions = {}) =>
  createHandler({
    routes: [],
    manifest: { islands: {}, loader: '' },
    channels: { chat: mod },
    options,
  })

function serve() {
  const app = handler()
  return Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request, srv) {
      if (request.method === 'GET') opened++
      return app(request, { upgradeWebSocket: bunUpgrader(srv, request) })
    },
    websocket: bunWebSocket,
  })
}

const real = globalThis.document
beforeEach(() => {
  log = []
  opened = 0
  server = serve()
})
afterEach(async () => {
  Object.assign(globalThis, { document: real })
  await server.stop(true)
  resetChannels()
})

const until = async (done: () => boolean) => {
  for (let i = 0; i < 600 && !done(); i++) await Bun.sleep(5)
  expect(done()).toBe(true)
}

/** WebTransport and the desktop bridge, without a browser. */
function streams() {
  const app = handler({ realtime: { transports: ['webtransport'] } })
  return webTransport({
    create: (path) => {
      const up = new TransformStream<Uint8Array, Uint8Array>()
      const down = new TransformStream<Uint8Array, Uint8Array>()
      opened++
      const ends = { readable: up.readable, writable: down.writable }
      return {
        ready: Promise.resolve(),
        closed: acceptWebTransport(app, new Request(path), ends),
        createBidirectionalStream: async () => ({
          readable: down.readable,
          writable: up.writable,
        }),
        close() {},
      }
    },
  })
}
/** As the Tauri bridge: the frames end, and nothing says so. */
const bridge = (): IpcTransport => {
  const hub = new Hub()
  return {
    async open(name, url, onFrame) {
      opened++
      const session = await open(name, mod, {}, new URL(url), undefined, hub)
      if (session instanceof Response) throw new Error('refused')
      session.attach(onFrame)
      return {
        send: (text) => void session.receive(text, 1024),
        close: () => void session.left(),
      }
    },
  }
}

const transports: Record<string, () => ConnectOptions> = {
  websocket: () => ({ baseUrl: server.url.origin, transport: 'websocket' }),
  sse: () => ({ baseUrl: server.url.origin, transport: 'sse' }),
  webtransport: () => ({ baseUrl: 'https://example.org', transport: streams() }),
  ipc: () => ({ baseUrl: 'https://example.org', transport: 'ipc', ipc: bridge() }),
}

for (const [transport, options] of Object.entries(transports)) {
  const dial = () => {
    const c = connect<typeof chat>('chat', { ...options(), reconnect: { min: 1 } })
    const seen: { states: State[]; errors: unknown[]; news: string[] } = {
      states: [],
      errors: [],
      news: [],
    }
    c.onState((state) => seen.states.push(state))
    c.onError((problem) => seen.errors.push(problem))
    c.on('news', (text) => seen.news.push(text))
    return { c, seen }
  }

  test(`${transport}: a closed connection is told why, and is not asked for again before the next page`, async () => {
    Object.assign(globalThis, { document: new EventTarget() })
    const { c, seen } = dial()
    await until(() => c.state === 'open')
    c.emit('say', 'first')
    c.emit('out', '')
    // Sent behind it: an answer that will never come. The event of nobody.
    const late = c.rpc.quit('late').catch((e) => e.problem)
    c.emit('say', 'unheard')
    await until(() => c.state === 'closed')
    expect(await late).toEqual(SIGNED_OUT)
    expect(await c.rpc.quit('later').catch((e) => e.problem)).toEqual(SIGNED_OUT)
    await until(() => log.length === 2)
    await Bun.sleep(40)
    expect(seen).toEqual({ states: ['open', 'closed'], errors: [SIGNED_OUT], news: ['first'] })
    expect([log, opened]).toEqual([['first', 'left, 0 there'], 1])

    document.dispatchEvent(new Event('fyrqo:navigate-end'))
    await until(() => c.state === 'open')
    c.emit('say', 'back')
    await until(() => seen.news.length === 2)
    expect([opened, seen.errors.length]).toEqual([2, 1])
    c.close()
  })

  test(`${transport}: a call whose handler closes the connection fails with the reason`, async () => {
    const { c } = dial()
    expect(await c.rpc.quit('now').catch((e) => e.problem)).toEqual(SIGNED_OUT)
    expect(c.state).toBe('closed')
    await until(() => log.length === 1)
    c.close()
  })
}

test('to(room).close() ends the connections of the room, and leave sees none of them', async () => {
  const [a, b, c] = Array.from({ length: 3 }, () =>
    connect<typeof chat>('chat', { baseUrl: server.url.origin, transport: 'websocket' }),
  )
  if (!a || !b || !c) throw new Error('three')
  await until(() => [a, b, c].every((x) => x.state === 'open'))
  a.emit('empty', `conn:${b.id}`)
  await until(() => b.state === 'closed')
  expect([a.state, c.state]).toEqual(['open', 'open'])
  a.emit('empty', 'everybody')
  await until(() => a.state === 'closed' && c.state === 'closed')
  await until(() => log.length === 3)
  expect(log).toEqual(['left, 2 there', 'left, 0 there', 'left, 0 there'])
})

test('a client that does not know the frame gets the error and the end of its socket', async () => {
  const ws = new WebSocket(`${server.url.origin.replace('http', 'ws')}/_fyrqo/ch/chat`)
  const frames: string[] = []
  ws.onmessage = (e) => frames.push(String(e.data))
  const closed = new Promise<[number, string]>((resolve) => {
    ws.onclose = (e) => resolve([e.code, e.reason])
  })
  await until(() => frames.length === 1)
  ws.send(JSON.stringify({ t: 'emit', e: 'out', d: '' }))
  expect(await closed).toEqual([1008, 'Refused'])
  expect(frames.slice(1)).toEqual([END])
})

test('a connection closed in join is refused with that problem, and leaves once', async () => {
  const events: string[] = []
  const closing: ChannelModule = {
    join: (conn: Conn) => conn.close(error(403, 'Not today')),
    leave: () => void events.push('left'),
  }
  const answer = await open('chat', closing, {}, new URL('http://a.b/'), undefined, new Hub())
  if (!(answer instanceof Response)) throw new Error('open')
  expect([answer.status, answer.headers.get('content-type')]).toEqual([
    403,
    'application/problem+json',
  ])
  expect(await answer.json()).toEqual({
    type: 'about:blank',
    title: 'Forbidden',
    status: 403,
    detail: 'Not today',
  })
  expect(events).toEqual(['left'])
})

test('a connection closed before its transport is there is told once that is', async () => {
  const hub = new Hub()
  const session = await open('chat', mod, {}, new URL('http://a.b/'), undefined, hub)
  if (session instanceof Response) throw new Error('refused')
  void hub.toRoom('everybody', JSON.parse(END))
  const got: string[] = []
  session.hangUp = () => void got.push('hung up')
  session.attach((text) => got.push(text))
  expect(got.slice(1)).toEqual([END, 'hung up'])
  await until(() => log.length === 1)
})

test('a connection closed before the host has opened its WebSocket is told once that is', async () => {
  const socket = new SocketShim()
  const upgradeWebSocket = () => ({ socket, response: new Response() })
  const headers = { upgrade: 'websocket' }
  await handler()(new Request('http://a.b/_fyrqo/ch/chat', { headers }), { upgradeWebSocket })
  const visitor = await open('chat', mod, {}, new URL('http://a.b/'), undefined)
  if (visitor instanceof Response) throw new Error('refused')
  await visitor.receive(JSON.stringify({ t: 'emit', e: 'empty', d: 'everybody' }), 1024)
  const got: unknown[] = []
  socket.open(
    (text) => got.push(text),
    (code, reason) => got.push([code, reason]),
  )
  expect(got.slice(1)).toEqual([END, [1008, 'Refused']])
  await until(() => log.length === 2)
})

test('a close reaches the connections of another instance, once each', async () => {
  const broker = memoryPubSub()
  const instance = () => {
    const at: { hub?: Hub } = {}
    const { relay, stop } = pubsubRelay(broker, 'chat', (room, text) => at.hub?.deliver(room, text))
    at.hub = new Hub(relay)
    return { hub: at.hub, stop }
  }
  const [one, two] = [instance(), instance()]
  const visit = async (hub: Hub) => {
    const session = await open('chat', mod, {}, new URL('http://a.b/'), undefined, hub)
    if (session instanceof Response) throw new Error('refused')
    const got: string[] = []
    session.hangUp = () => void got.push('hung up')
    session.attach((text) => got.push(text))
    return { session, got }
  }
  const [a, b, c] = [await visit(one.hub), await visit(two.hub), await visit(two.hub)]
  two.hub.leave(c.session, 'everybody')
  await a.session.receive(JSON.stringify({ t: 'emit', e: 'empty', d: 'everybody' }), 1024)
  await until(() => log.length === 2)
  expect([a.got.slice(1), b.got.slice(1), c.got.slice(1)]).toEqual([
    [END, 'hung up'],
    [END, 'hung up'],
    [],
  ])
  one.stop()
  two.stop()
})
