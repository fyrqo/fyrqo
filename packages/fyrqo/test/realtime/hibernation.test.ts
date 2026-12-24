/**
 * Channels on Cloudflare Durable Objects (RFC 0003 §6), against a small in-memory stand-in for
 * the runtime: `WebSocketPair`, `DurableObjectState` (hibernatable sockets, attachments, storage)
 * and a namespace that routes `idFromName` to one object per name.
 */
import { afterAll, beforeAll, expect, jest, spyOn, test } from 'bun:test'
import { CHANNEL_VISITOR_HEADER, REALTIME_CLOSE_TIMEOUT } from '#config/defaults'
import { error } from '#server'
import { s } from '../../src/openapi/index.ts'
import { channel } from '../../src/realtime/channel.ts'
import {
  ATTACHMENT_MAX_BYTES,
  asciiJson,
  type ChannelsState,
  channelsObject,
  forwardChannel,
  LOCALS_HEADER,
  roomObjectName,
} from '../../src/realtime/cloudflare.ts'
import { PING } from '../../src/realtime/protocol.ts'
import { type ChannelSender, channelSenders } from '../../src/realtime/senders.ts'
import { type ChannelModule, type Conn, serveChannel } from '../../src/realtime/server.ts'

/** The server end of a pair: what it sends, and an attachment like workerd's. */
class FakeSocket {
  sent: string[] = []
  closed = false
  code: number | undefined
  private attachment: unknown = null
  send(text: string): void {
    this.sent.push(text)
  }
  close(code?: number): void {
    // As the runtime does: 1005 is what it reports for a close without a code, and nobody may send it.
    if (code === 1005) throw new TypeError(`Invalid WebSocket close code: ${code}.`)
    this.code ??= code
    this.closed = true
  }
  addEventListener(): void {}
  accept(): void {
    throw new Error('hibernatable sockets are not accept()ed')
  }
  serializeAttachment(v: unknown): void {
    // Structured clone, as the runtime does.
    this.attachment = structuredClone(v)
  }
  deserializeAttachment(): unknown {
    return structuredClone(this.attachment)
  }
  frames(): { t: string; id?: number; e?: string; d?: unknown; problem?: { status: number } }[] {
    return this.sent.map((t) => JSON.parse(t))
  }
}

class FakeState implements ChannelsState {
  sockets: FakeSocket[] = []
  answers: unknown
  setWebSocketAutoResponse(pair: unknown): void {
    this.answers = pair
  }
  store = new Map<string, unknown>()
  pending: Promise<unknown>[] = []
  acceptWebSocket(ws: unknown): void {
    this.sockets.push(ws as FakeSocket)
  }
  getWebSockets() {
    return this.sockets.filter((s) => !s.closed) as never
  }
  waitUntil(p: Promise<unknown>): void {
    this.pending.push(p)
  }
  storage = {
    get: async <T>(k: string) => this.store.get(k) as T | undefined,
    put: async (k: string, v: unknown) => void this.store.set(k, structuredClone(v)),
  }
}

let last: FakeSocket | undefined
const g = globalThis as { WebSocketPair?: unknown; WebSocketRequestResponsePair?: unknown }
const before = { ...g }
beforeAll(() => {
  g.WebSocketRequestResponsePair = class {
    constructor(
      readonly request: string,
      readonly response: string,
    ) {}
  }
  g.WebSocketPair = class {
    0 = {}
    1 = new FakeSocket()
    constructor() {
      last = this[1]
    }
  }
})
afterAll(() => {
  g.WebSocketPair = before.WebSocketPair
  g.WebSocketRequestResponsePair = before.WebSocketRequestResponsePair
})
// Bun's Response refuses status 101 outside a server; the runtime allows it with `webSocket`.
const RealResponse = Response
beforeAll(() => {
  globalThis.Response = class extends RealResponse {
    constructor(body?: BodyInit | null, init?: ResponseInit) {
      super(body, init?.status === 101 ? { ...init, status: 200, statusText: 'Switching' } : init)
    }
  } as typeof Response
})
afterAll(() => {
  globalThis.Response = RealResponse
})

/** The urls whose `leave` ran. */
const left: string[] = []

const chat: ChannelModule = {
  async join(conn: Conn) {
    const requested = conn.url.searchParams.get('room')
    if (requested === 'red' || requested === 'blue') conn.join(requested)
    conn.set({ user: conn.locals.user })
  },
  async enter(conn: Conn, room: string) {
    conn.join(room)
    return conn.presence(room)
  },
  async say(conn: Conn, msg: { room: string; text: string }) {
    conn.to(msg.room).emit('said', msg.text)
  },
  async shout(conn: Conn, text: string) {
    conn.broadcast('shout', text)
  },
  async grow(conn: Conn, size: number) {
    conn.set({ blob: 'x'.repeat(size) })
  },
  out: (conn: Conn) => conn.close(error(401, 'Signed out')),
  hang: () => new Promise(() => {}),
  leave(conn: Conn) {
    left.push(conn.url.href)
  },
}

const defaults = { heartbeat: 60_000, maxMessageBytes: 65_536, transports: ['websocket', 'sse'] }
const FyrqoChannels = channelsObject({ chat }, { binding: 'FYRQO_CHANNELS', defaults })
type Instance = InstanceType<typeof FyrqoChannels>

/** One object per name; `wake` replaces an object with a fresh instance over the same state. */
function namespace(Channels = FyrqoChannels) {
  const states = new Map<string, FakeState>()
  const objects = new Map<string, Instance>()
  const env: Record<string, unknown> = {}
  const ns = {
    idFromName: (name: string) => name,
    get: (id: unknown) => ({
      fetch: (request: Request) => object(id as string).fetch(request),
    }),
  }
  env.FYRQO_CHANNELS = ns
  const state = (name: string): FakeState => {
    let s = states.get(name)
    if (!s) {
      s = new FakeState()
      states.set(name, s)
    }
    return s
  }
  const object = (name: string): Instance => {
    let o = objects.get(name)
    if (!o) {
      o = new Channels(state(name), env)
      objects.set(name, o)
    }
    return o
  }
  return {
    ns,
    object,
    state,
    /** Hibernation: the instance is gone; the sockets and storage stay. */
    wake(name: string): Instance {
      objects.delete(name)
      return object(name)
    },
    async settle(): Promise<void> {
      for (let i = 0; i < 5; i++)
        for (const s of states.values()) await Promise.all(s.pending.splice(0))
    },
  }
}

async function connect(
  world: ReturnType<typeof namespace>,
  room = '',
  locals: Record<string, unknown> = { user: 'ann' },
): Promise<FakeSocket> {
  const url = `https://app.test/_fyrqo/ch/chat${room ? `?room=${room}` : ''}`
  const response = await forwardChannel(
    world.ns,
    'chat',
    new Request(url, { headers: { upgrade: 'websocket', [LOCALS_HEADER]: '{"user":"mallory"}' } }),
    new URL(url),
    locals,
  )
  expect(response.status).toBe(200)
  await world.settle()
  return last as FakeSocket
}

const rpc = (id: number, m: string, d: unknown) => JSON.stringify({ t: 'rpc', id, m, d })

test('a hibernated object rebuilds its hub from the attachments: rooms, data, locals', async () => {
  const world = namespace()
  const a = await connect(world)
  const b = await connect(world, '', { user: 'bob' })
  const name = roomObjectName('chat', '')
  await world.object(name).webSocketMessage(a, rpc(1, 'enter', 'lobby'))
  await world.object(name).webSocketMessage(b, rpc(2, 'enter', 'lobby'))
  // The locals came from the hooks (the argument), not from a header the client sent.
  expect(b.frames().at(-1)).toEqual({ t: 'rpc', id: 2, d: [{ user: 'ann' }, { user: 'bob' }] })

  const woken = world.wake(name)
  await woken.webSocketMessage(
    a,
    JSON.stringify({ t: 'emit', e: 'say', d: { room: 'lobby', text: 'hi' } }),
  )
  expect(b.frames().at(-1)).toEqual({ t: 'emit', e: 'said', d: 'hi' })
  await woken.webSocketMessage(b, rpc(3, 'enter', 'lobby'))
  expect(b.frames().at(-1)).toEqual({ t: 'rpc', id: 3, d: [{ user: 'ann' }, { user: 'bob' }] })

  // Closing one runs `leave` and drops it from presence.
  await woken.webSocketClose(a, 1000, 'bye')
  await woken.webSocketMessage(b, rpc(4, 'enter', 'lobby'))
  expect(b.frames().at(-1)).toEqual({ t: 'rpc', id: 4, d: [{ user: 'bob' }] })
})

test('a client that closes its socket is answered, also when it gave no code', async () => {
  const world = namespace()
  const object = world.object(roomObjectName('chat', ''))
  for (const [got, answer] of [
    [1000, 1000],
    [4001, 4001],
    [1005, undefined],
  ] as const) {
    const a = await connect(world)
    await object.webSocketClose(a, got, '')
    expect({ got, closed: a.closed, answer: a.code }).toEqual({ got, closed: true, answer })
  }
})

test('what a channel sends is compared with its contract, also when the object has slept', async () => {
  const output = s.array(s.string())
  const contract = channel({ rpc: { list: { input: s.object({}), output } } })
  const chat: ChannelModule = { contract, list: () => [1] }
  const error = spyOn(console, 'error').mockImplementation(() => {})
  const last = async (check: boolean): Promise<unknown[]> => {
    const world = namespace(
      channelsObject({ chat }, { binding: 'FYRQO_CHANNELS', defaults, check }),
    )
    const a = await connect(world)
    const name = roomObjectName('chat', '')
    await world.object(name).webSocketMessage(a, rpc(1, 'list', {}))
    await world.wake(name).webSocketMessage(a, rpc(2, 'list', {}))
    return a.frames().slice(-2)
  }
  try {
    const wrong = { problem: expect.objectContaining({ status: 500 }) }
    expect(await last(true)).toEqual([
      { t: 'error', id: 1, ...wrong },
      { t: 'error', id: 2, ...wrong },
    ])
    expect(await last(false)).toEqual([
      { t: 'rpc', id: 1, d: [1] },
      { t: 'rpc', id: 2, d: [1] },
    ])
    expect(error).toHaveBeenCalledTimes(2)
  } finally {
    error.mockRestore()
  }
})

test('limits count the visitor that the Worker names, also after the object has slept', async () => {
  const limited: ChannelModule = {
    rateLimit: { limit: 1, window: 3600 },
    connections: { limit: 1 },
    echo: (_: Conn, text: string) => text,
  }
  const world = namespace(
    channelsObject({ chat: limited }, { binding: 'FYRQO_CHANNELS', defaults }),
  )
  const url = 'https://app.test/_fyrqo/ch/chat'
  const ask = (address: string | undefined) => {
    // What a client sends for this header counts for nothing.
    const headers = { upgrade: 'websocket', [CHANNEL_VISITOR_HEADER]: '{"connections":"me"}' }
    const visitor = address && { messages: address, connections: address }
    const request = new Request(url, { headers })
    return forwardChannel(world.ns, 'chat', request, new URL(url), {}, visitor || undefined)
  }
  expect((await ask('203.0.113.1')).status).toBe(200)
  const a = last as FakeSocket
  const full = await ask('203.0.113.1')
  expect([full.status, full.headers.get('retry-after')]).toEqual([429, '5'])
  expect((await ask('203.0.113.2')).status).toBe(200)
  // A channel whose limits name nobody.
  expect((await ask(undefined)).status).toBe(200)
  expect((await ask(undefined)).status).toBe(200)

  const name = roomObjectName('chat', '')
  const woken = world.wake(name)
  expect((await ask('203.0.113.1')).status).toBe(429)
  await woken.webSocketMessage(a, rpc(1, 'echo', 'a'))
  await woken.webSocketMessage(a, rpc(2, 'echo', 'b'))
  expect(a.frames().slice(1)).toEqual([
    { t: 'rpc', id: 1, d: 'a' },
    { t: 'error', id: 2, problem: expect.objectContaining({ status: 429 }) },
  ])
  await woken.webSocketClose(a, 1005, '')
  expect((await ask('203.0.113.1')).status).toBe(200)
})

test('the pings of the clients do not wake the object: its host answers them', async () => {
  const world = namespace()
  await connect(world)
  const name = roomObjectName('chat', '')
  const answers = { request: PING, response: '{"t":"pong"}' }
  expect(world.state(name).answers).toEqual(answers)
  world.state(name).answers = undefined
  world.wake(name)
  expect(world.state(name).answers).toEqual(answers)
})

test('locals in any script reach the room object: the header carries them as ASCII JSON', async () => {
  const user = '李雷 Zoë 😀\u007f'
  const header = asciiJson(JSON.stringify({ user }))
  expect(header).toMatch(/^[\x20-\x7e]*$/)
  expect(JSON.parse(header)).toEqual({ user })
  // The same spelling as the Rust worker's ascii_json: UTF-16 units, lower-case hex.
  expect(asciiJson('"李😀"')).toBe('"\\u674e\\ud83d\\ude00"')
  const world = namespace()
  const a = await connect(world, '', { user })
  await world.object(roomObjectName('chat', '')).webSocketMessage(a, rpc(1, 'enter', 'lobby'))
  expect(a.frames().at(-1)).toEqual({ t: 'rpc', id: 1, d: [{ user }] })
})

test('state past the 16 KiB attachment limit gets an error frame and is not saved', async () => {
  const world = namespace()
  const a = await connect(world)
  const name = roomObjectName('chat', '')
  await world.object(name).webSocketMessage(a, rpc(1, 'grow', 100))
  const saved = a.deserializeAttachment()
  await world.object(name).webSocketMessage(a, rpc(2, 'grow', ATTACHMENT_MAX_BYTES))
  const error = a.frames().find((f) => f.t === 'error')
  expect(error?.problem?.status).toBe(413)
  expect(a.deserializeAttachment()).toEqual(saved)
})

test('one object per room: to(room) reaches the room object, broadcast fans out to every room', async () => {
  const world = namespace()
  const home = await connect(world)
  const red = await connect(world, 'red')
  const blue = await connect(world, 'blue')
  // The channel allowed this room: the room's object has the member.
  const redObject = world.object(roomObjectName('chat', 'red'))
  await redObject.webSocketMessage(red, rpc(1, 'enter', 'red'))
  expect(red.frames().at(-1)).toEqual({ t: 'rpc', id: 1, d: [{ user: 'ann' }] })
  // The room objects registered with the channel's own object.
  expect(world.state(roomObjectName('chat', '')).store.get('rooms')).toEqual(['red', 'blue'])

  await world
    .object(roomObjectName('chat', ''))
    .webSocketMessage(
      home,
      JSON.stringify({ t: 'emit', e: 'say', d: { room: 'red', text: 'to red' } }),
    )
  await world.settle()
  expect(red.frames().at(-1)).toEqual({ t: 'emit', e: 'said', d: 'to red' })
  expect(blue.frames().some((f) => f.d === 'to red')).toBe(false)

  await world
    .object(roomObjectName('chat', 'blue'))
    .webSocketMessage(blue, JSON.stringify({ t: 'emit', e: 'shout', d: 'all' }))
  await world.settle()
  for (const ws of [home, red, blue])
    expect(ws.frames().filter((f) => f.d === 'all')).toHaveLength(1)

  // The last connection of a room unregisters it.
  await world.object(roomObjectName('chat', 'blue')).webSocketClose(blue, 1000, '')
  await world.settle()
  expect(world.state(roomObjectName('chat', '')).store.get('rooms')).toEqual(['red'])
})

test('a relay before first join leaves a usable room, including SSE cleanup', async () => {
  const world = namespace()
  const home = await connect(world)
  const index = roomObjectName('chat', '')
  const post = (text: string) =>
    world
      .object(index)
      .webSocketMessage(home, JSON.stringify({ t: 'emit', e: 'say', d: { room: 'red', text } }))
  await post('empty')
  await world.settle()
  const url = new URL('https://app.test/_fyrqo/ch/chat?room=red')
  const response = await forwardChannel(world.ns, 'chat', new Request(url), url, { user: 'reader' })
  await world.settle()
  expect(world.state(index).store.get('rooms')).toEqual(['red'])
  await response.body?.cancel()
  await world.settle()
  expect(world.state(index).store.get('rooms')).toEqual([])
  const next = await connect(world, 'red')
  await post('once')
  await world.settle()
  expect(next.frames().filter((f) => f.d === 'once')).toHaveLength(1)
})

test('without the object, a Worker refuses the WebSocket before `join` runs, and serves the client over SSE', async () => {
  let joined = 0
  const mod: ChannelModule = { join: () => void joined++ }
  const url = new URL('https://app.test/_fyrqo/ch/isolate')
  const visit = (headers: Record<string, string>) =>
    serveChannel({
      name: 'isolate',
      mod,
      request: new Request(url, { headers }),
      url,
      locals: {},
      defaults,
    })
  const refused = await visit({ upgrade: 'websocket' })
  expect([refused.status, joined]).toEqual([426, 0])
  expect(await refused.json()).toMatchObject({
    status: 426,
    detail: expect.stringContaining('SSE'),
  })
  const stream = await visit({ accept: 'text/event-stream' })
  expect([stream.status, joined]).toEqual([200, 1])
  await stream.body?.cancel()
})

test('messages that wait for a handler have a limit: above it the socket is closed, and `leave` runs once', async () => {
  const world = namespace()
  const a = await connect(world, 'busy')
  const object = world.object(roomObjectName('chat', 'busy'))
  void object.webSocketMessage(a, rpc(1, 'hang', null))
  const shout = JSON.stringify({ t: 'emit', e: 'shout', d: 'x'.repeat(60_000) })
  const gone = () => left.filter((url) => url.endsWith('room=busy')).length
  let [sent, last] = [0, Promise.resolve()]
  jest.useFakeTimers()
  try {
    for (; !a.closed && sent < 100; sent++) last = object.webSocketMessage(a, shout)
    expect({ code: a.code, sent, gone: gone() }).toEqual({ code: 1008, sent: 18, gone: 0 })
    // The handler has its time.
    jest.advanceTimersByTime(REALTIME_CLOSE_TIMEOUT)
    await last
  } finally {
    jest.useRealTimers()
  }
  expect(gone()).toBe(1)
  // The socket's last events, one of them after the object has slept.
  await object.webSocketMessage(a, shout)
  await world.wake(roomObjectName('chat', 'busy')).webSocketClose(a, 1008, '')
  expect(gone()).toBe(1)
})

test("a close reaches the room's object, awake or not, and leave runs once", async () => {
  left.length = 0
  const world = namespace()
  const [a, b] = [await connect(world, 'red'), await connect(world, 'blue')]
  const [red, blue] = ['red', 'blue'].map((room) => roomObjectName('chat', room))
  if (!red || !blue) throw new Error('two rooms')
  world.wake(red)
  const senders = channelSenders({
    channels: { chat },
    pubsub: () => undefined,
    env: () => ({ FYRQO_CHANNELS: world.ns }),
    waitUntil: (_platform, task) => world.state(blue).waitUntil(task),
    check: false,
  })(undefined)
  const sender: ChannelSender = Reflect.get(senders, 'chat')
  sender.broadcast('said', 'to all')
  await world.settle()
  sender.to('red').close(error(401, 'Signed out'))
  await world.settle()
  expect(a.frames().slice(-2)).toMatchObject([
    { t: 'emit', d: 'to all' },
    { t: 'error', problem: { status: 401, detail: 'Signed out' }, end: true },
  ])
  expect([a.closed, a.code, b.closed]).toEqual([true, 1008, false])
  expect(b.frames().at(-1)).toMatchObject({ t: 'emit', d: 'to all' })
  // The runtime tells of the end of the socket, also to an object that has slept.
  await world.object(red).webSocketClose(a as never, 1008, '')
  await world.wake(red).webSocketClose(a as never, 1008, '')
  await world.settle()
  expect(left).toEqual(['https://app.test/_fyrqo/ch/chat?room=red'])
  expect(() => sender.to('conn:1').emit('said', 'x')).toThrow('Durable Object')
})

test('a handler closes its own connection in an object', async () => {
  left.length = 0
  const world = namespace()
  const a = await connect(world)
  await world.object(roomObjectName('chat', '')).webSocketMessage(a as never, rpc(1, 'out', null))
  await world.settle()
  expect(a.frames().at(-1)).toMatchObject({ t: 'error', problem: { status: 401 }, end: true })
  expect([a.code, left.length, a.deserializeAttachment()]).toEqual([1008, 1, null])
})
