import { afterEach, expect, test } from 'bun:test'
import { s } from '#openapi'
import { serveBun } from '#serve/bun'
import { serveNode } from '#serve/node'
import {
  type ChannelModule,
  type Conn,
  channel,
  connect,
  resetChannels,
  serveChannel,
} from '../../src/realtime/index.ts'
import { CHANNEL_TOKEN_HEADER } from '../../src/realtime/protocol.ts'

const contract = channel({
  client: { send: s.object({ text: s.string().min(1) }) },
  server: {
    message: s.object({ from: s.string(), text: s.string() }),
    presence: s.array(s.unknown()),
  },
  rpc: { echo: { input: s.object({ n: s.integer() }), output: s.integer() } },
})

const mod: ChannelModule = {
  contract,
  async join(conn: Conn) {
    if (conn.url.searchParams.get('deny'))
      throw Object.assign(new Error('nope'), { status: 401, message: 'nope' })
    conn.set({ id: conn.id })
    conn.join('room')
    conn.to('room').emit('presence', conn.presence('room'))
  },
  async send(conn: Conn, msg: { text: string }) {
    conn.to('room').emit('message', { from: conn.id, text: msg.text })
  },
  async echo(_conn: Conn, input: { n: number }) {
    return input.n * 2
  },
}

const defaults = {
  heartbeat: 60_000,
  maxMessageBytes: 1024,
  transports: ['websocket', 'sse'] as const,
}

const handler = async (
  request: Request,
  platform?: { upgradeWebSocket?: never },
): Promise<Response> =>
  serveChannel({
    name: 'chat',
    mod,
    request,
    url: new URL(request.url),
    locals: {},
    upgrade: platform?.upgradeWebSocket,
    defaults,
  })

afterEach(() => resetChannels())

function sseReader(res: Response): (count: number) => Promise<Record<string, unknown>[]> {
  const reader = (res.body as ReadableStream<Uint8Array>).getReader()
  const dec = new TextDecoder()
  let buf = ''
  return async (count) => {
    const out: Record<string, unknown>[] = []
    while (out.length < count) {
      for (let i = buf.indexOf('\n\n'); i >= 0 && out.length < count; i = buf.indexOf('\n\n')) {
        const chunk = buf.slice(0, i)
        buf = buf.slice(i + 2)
        if (chunk.startsWith('data: ')) out.push(JSON.parse(chunk.slice(6)))
      }
      if (out.length >= count) break
      const { value, done } = await reader.read()
      if (done) break
      buf += dec.decode(value)
    }
    return out
  }
}

test('SSE POSTs need the session token: the public conn.id alone runs nothing', async () => {
  let ran = 0
  const victim: ChannelModule = { act: () => void ran++ }
  const serve = (request: Request, transports: readonly string[] = ['websocket', 'sse']) =>
    serveChannel({
      name: 'bank',
      mod: victim,
      request,
      url: new URL(request.url),
      locals: { user: 'alice' },
      defaults: { ...defaults, transports },
    })
  const res = await serve(new Request('http://x/_fyrqo/ch/bank'))
  const [hello] = await sseReader(res)(1)
  const { id, token } = hello as { id: string; token: string }
  expect(token).not.toBe(id)
  const post = (headers: Record<string, string>, transports?: readonly string[]) =>
    serve(
      new Request(`http://x/_fyrqo/ch/bank?sid=${id}`, {
        method: 'POST',
        headers,
        body: '{"t":"emit","e":"act","d":null}',
      }),
      transports,
    )
  expect((await post({})).status).toBe(404)
  expect((await post({ [CHANNEL_TOKEN_HEADER]: id })).status).toBe(404)
  expect(
    (
      await post({
        [CHANNEL_TOKEN_HEADER]: `${token.slice(0, -1)}${token.endsWith('0') ? '1' : '0'}`,
      })
    ).status,
  ).toBe(404)
  // Without SSE among the transports, no POST is taken at all.
  expect((await post({ [CHANNEL_TOKEN_HEADER]: token }, ['websocket'])).status).toBe(400)
  await Bun.sleep(10)
  expect(ran).toBe(0)
  expect((await post({ [CHANNEL_TOKEN_HEADER]: token })).status).toBe(204)
  await Bun.sleep(10)
  expect(ran).toBe(1)
})

test('an SSE client too far behind is disconnected; one that reads keeps up', async () => {
  const chunk = 'x'.repeat(20_000)
  const feed: ChannelModule = {
    join: (conn: Conn) => void conn.join('all'),
    // 10 frames of 20 kB to everyone: 200 kB a call.
    blast: (conn: Conn) => {
      for (let i = 0; i < 10; i++) conn.to('all').emit('chunk', chunk)
    },
  }
  const serve = (request: Request) =>
    serveChannel({
      name: 'feed',
      mod: feed,
      request,
      url: new URL(request.url),
      locals: {},
      defaults,
    })
  const slow = await serve(new Request('http://x/_fyrqo/ch/feed'))
  const fast = await serve(new Request('http://x/_fyrqo/ch/feed'))
  const fastFrames = sseReader(fast)
  const [hello] = await fastFrames(1)
  const { id, token } = hello as { id: string; token: string }
  // 8 calls: 1.6 MB to each client. The fast one reads after each; the slow one never does.
  for (let i = 0; i < 8; i++) {
    const res = await serve(
      new Request(`http://x/_fyrqo/ch/feed?sid=${id}`, {
        method: 'POST',
        headers: { [CHANNEL_TOKEN_HEADER]: token },
        body: '{"t":"emit","e":"blast","d":null}',
      }),
    )
    expect(res.status).toBe(204)
    await Bun.sleep(5)
    expect((await fastFrames(10)).length).toBe(10)
  }
  const reader = (slow.body as ReadableStream<Uint8Array>).getReader()
  await expect(reader.read()).rejects.toThrow('too far behind')
})

test('`realtime.maxQueuedBytes` sets how far behind a client may fall', async () => {
  const chunk = 'x'.repeat(20_000)
  const feed: ChannelModule = {
    join: (conn: Conn) => void conn.join('all'),
    // 10 frames of 20 kB to everyone: 200 kB, a fifth of what may wait by default.
    blast: (conn: Conn) => {
      for (let i = 0; i < 10; i++) conn.to('all').emit('chunk', chunk)
    },
  }
  /** Opens a client that never reads and one that sends one blast: whether the first was disconnected. */
  const dropped = async (options: { maxQueuedBytes?: number }): Promise<boolean> => {
    const serve = (request: Request) =>
      serveChannel({
        name: 'feed',
        mod: feed,
        request,
        url: new URL(request.url),
        locals: {},
        defaults,
        options,
      })
    const slow = await serve(new Request('http://x/_fyrqo/ch/feed'))
    const fast = await serve(new Request('http://x/_fyrqo/ch/feed'))
    const fastFrames = sseReader(fast)
    const [hello] = await fastFrames(1)
    const { id, token } = hello as { id: string; token: string }
    const res = await serve(
      new Request(`http://x/_fyrqo/ch/feed?sid=${id}`, {
        method: 'POST',
        headers: { [CHANNEL_TOKEN_HEADER]: token },
        body: '{"t":"emit","e":"blast","d":null}',
      }),
    )
    expect(res.status).toBe(204)
    await Bun.sleep(5)
    const reader = (slow.body as ReadableStream<Uint8Array>).getReader()
    try {
      // What was queued is still read; a stream that was ended for being behind rejects.
      for (let i = 0; i < 4; i++) await reader.read()
      return false
    } catch (error) {
      expect(String(error)).toContain('too far behind')
      return true
    } finally {
      await reader.cancel().catch(() => {})
    }
  }
  expect(await dropped({})).toBe(false)
  expect(await dropped({ maxQueuedBytes: 50_000 })).toBe(true)
})

test('SSE + POST: hello, presence, events, RPC, validation errors', async () => {
  const res = await handler(new Request('http://x/_fyrqo/ch/chat'))
  expect(res.headers.get('content-type')).toBe('text/event-stream')
  const sseFrames = sseReader(res)
  const [hello, presence] = await sseFrames(2)
  const { id, token } = hello as { id: string; token: string }
  // How often the stream says something at least, so that the client finds out when it is dead.
  expect(hello).toEqual({ t: 'hello', id, token, heartbeat: defaults.heartbeat })
  expect(token).toMatch(/^[\da-f]{64}$/)
  expect(presence).toEqual({ t: 'emit', e: 'presence', d: [{ id }] })
  const post = (body: string) =>
    handler(
      new Request(`http://x/_fyrqo/ch/chat?sid=${id}`, {
        method: 'POST',
        headers: { [CHANNEL_TOKEN_HEADER]: token },
        body,
      }),
    )
  expect((await post('{"t":"emit","e":"send","d":{"text":"hi"}}')).status).toBe(204)
  await post('{"t":"rpc","id":7,"m":"echo","d":{"n":21}}')
  await post('{"t":"rpc","id":8,"m":"echo","d":{"n":"x"}}')
  await post('{"t":"emit","e":"nope"}')
  await post('garbage')
  await post('{"t":"ping"}')
  const frames = await sseFrames(6)
  expect(frames).toEqual([
    { t: 'emit', e: 'message', d: { from: id, text: 'hi' } },
    { t: 'rpc', id: 7, d: 42 },
    {
      t: 'error',
      id: 8,
      problem: {
        type: 'about:blank',
        title: 'Bad Request',
        status: 400,
        detail: 'Invalid message',
        errors: [{ path: '/n', message: 'Expected integer' }],
      },
    },
    {
      t: 'error',
      problem: {
        type: 'about:blank',
        title: 'Not Found',
        status: 404,
        detail: 'Unknown event "nope"',
      },
    },
    {
      t: 'error',
      problem: {
        type: 'about:blank',
        title: 'Bad Request',
        status: 400,
        detail: 'Invalid message',
      },
    },
    { t: 'pong' },
  ])
  expect(
    (await handler(new Request('http://x/_fyrqo/ch/chat?sid=bad', { method: 'POST', body: '' })))
      .status,
  ).toBe(404)
  const refused = await handler(new Request('http://x/_fyrqo/ch/chat?deny=1'))
  expect(refused.status).toBe(401)
  expect(await refused.json()).toEqual({
    type: 'about:blank',
    title: 'Unauthorized',
    status: 401,
    detail: 'nope',
  })
})

for (const host of ['bun', 'node'] as const) {
  test(`WebSocket on ${host} with the typed client (rooms, presence, RPC)`, async () => {
    const running =
      host === 'bun'
        ? await serveBun((r: Request, p: unknown) => handler(r, p as never), {
            port: 0,
            host: '127.0.0.1',
            shutdown: { signals: false },
          })
        : await serveNode((r: Request, p: unknown) => handler(r, p as never), {
            port: 0,
            host: '127.0.0.1',
            shutdown: { signals: false },
          })
    try {
      // No TLS configured: plain HTTP, so the client connects over `ws://`.
      expect(running.url.protocol).toBe('http:')
      const base = running.url.origin
      const a = connect<typeof contract>('chat', {
        baseUrl: base,
        transport: 'websocket',
        reconnect: false,
      })
      const b = connect<typeof contract>('chat', {
        baseUrl: base,
        transport: 'websocket',
        reconnect: false,
      })
      const got: unknown[] = []
      b.on('message', (m) => got.push(m))
      await new Promise<void>((r) => {
        const check = () => (a.state === 'open' && b.state === 'open' ? r() : setTimeout(check, 10))
        check()
      })
      expect(a.transport).toBe('websocket')
      expect(await a.rpc.echo({ n: 5 })).toBe(10)
      await expect(a.call('echo', { n: 1.5 })).rejects.toThrow('Invalid message')
      a.emit('send', { text: 'hello' })
      await new Promise((r) => setTimeout(r, 100))
      expect(got).toEqual([{ from: a.id, text: 'hello' }])
      a.close()
      b.close()
    } finally {
      await running.stop()
    }
  })
}

test('SSE fallback in the client when WebSocket is unavailable', async () => {
  const running = await serveBun((r: Request) => handler(r), {
    port: 0,
    host: '127.0.0.1',
    shutdown: { signals: false },
  })
  try {
    const c = connect<typeof contract>('chat', { baseUrl: running.url.origin, reconnect: false })
    await new Promise<void>((r) => {
      const check = () => (c.state === 'open' ? r() : setTimeout(check, 10))
      check()
    })
    expect(c.transport).toBe('sse')
    expect(await c.rpc.echo({ n: 4 })).toBe(8)
    c.close()
  } finally {
    await running.stop()
  }
})

test('an IPC transport carries frames in-process', async () => {
  const { connect, setIpcTransport } = await import('../../src/realtime/client.ts')
  const sent: string[] = []
  let deliver: (t: string) => void = () => {}
  setIpcTransport({
    async open(name, url, onFrame) {
      expect(name).toBe('chat')
      expect(url).toContain('/_fyrqo/ch/chat')
      deliver = onFrame
      // The server's hello can arrive before the open call resolves.
      onFrame('{"t":"hello","id":"x1"}')
      return { send: (t) => sent.push(t), close: () => {} }
    },
  })
  try {
    const c = connect<never>('chat', { baseUrl: 'fyrqo://localhost' })
    const reply = c.call('history', { room: 'a' })
    await Bun.sleep(0)
    expect(c.transport).toBe('ipc')
    expect(c.id).toBe('x1')
    expect(sent).toEqual(['{"t":"rpc","id":1,"m":"history","d":{"room":"a"}}'])
    deliver('{"t":"rpc","id":1,"d":[1,2]}')
    expect(await reply).toEqual([1, 2])
    c.close()
  } finally {
    setIpcTransport(null)
  }
})

test('conn.platform is the platform of the request that opened the connection', async () => {
  const seen: unknown[] = []
  const platform = { env: { GREETING: 'hello' } }
  const res = await serveChannel({
    name: 'platform',
    mod: {
      join(conn: Conn) {
        seen.push(conn.platform)
      },
    },
    request: new Request('http://x/_fyrqo/ch/platform'),
    url: new URL('http://x/_fyrqo/ch/platform'),
    locals: {},
    platform,
    defaults,
  })
  await res.body?.cancel()
  expect(seen).toEqual([platform])
  expect(seen[0]).toBe(platform)
})
