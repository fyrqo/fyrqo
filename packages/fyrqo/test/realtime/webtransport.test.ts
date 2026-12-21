import { afterEach, expect, test } from 'bun:test'
import { createHandler } from '#server'
import {
  acceptWebTransport,
  type ChannelModule,
  type Conn,
  connect,
  type RealtimeOptions,
  resetChannels,
  webTransport,
} from '../../src/realtime/index.ts'

afterEach(() => resetChannels())

const baseUrl = 'https://example.org'
const url = `${baseUrl}/_fyrqo/ch/chat`
const handler = (
  mod: ChannelModule,
  realtime: RealtimeOptions = { transports: ['webtransport'] },
) =>
  createHandler({
    routes: [],
    manifest: { islands: {}, loader: '' },
    options: { realtime },
    hooks: { before: [() => ({ locals: { member: 'A' } })] },
    channels: { chat: mod },
  })

function pair() {
  // Break both prefixes and UTF-8 sequences across chunks.
  const fragment = () =>
    new TransformStream<Uint8Array, Uint8Array>({
      transform(bytes, ctrl) {
        for (const byte of bytes) ctrl.enqueue(Uint8Array.of(byte))
      },
    })
  const outgoing = fragment()
  const incoming = fragment()
  return {
    server: { readable: outgoing.readable, writable: incoming.writable },
    client: { readable: incoming.readable, writable: outgoing.writable },
  }
}

test('WebTransport carries ordered channel RPCs over split frames with hook locals, rooms and teardown', async () => {
  const { client, server } = pair()
  const calls: unknown[] = []
  const app = handler({
    join(conn) {
      calls.push([conn.locals.member, conn.url.searchParams.get('room')])
    },
    async echo(_conn: Conn, data: unknown) {
      calls.push(data)
      await Promise.resolve()
      return data
    },
    leave() {
      calls.push('left')
    },
  })
  let done: Promise<Response> | undefined
  const transport = webTransport({
    create: (path) => {
      done = acceptWebTransport(app, new Request(path), server)
      return {
        ready: Promise.resolve(),
        closed: done,
        createBidirectionalStream: async () => client,
        close() {},
      }
    },
  })
  const c = connect<unknown>('chat', { transport, baseUrl, room: 'a + b', reconnect: false })
  try {
    const values = await Promise.all([c.call('echo', 'é🍃'), c.call('echo', 'b')])
    expect(values).toEqual(['é🍃', 'b'])
    // A channel without a contract can dispatch only the functions its module exports.
    await expect(c.call('toString')).rejects.toMatchObject({ problem: { status: 404 } })
    expect(c.transport).toBe('webtransport')
    expect(c.id).toBeTruthy()
  } finally {
    c.close()
  }
  expect((await done)?.status).toBe(204)
  expect(calls).toEqual([['A', 'a + b'], 'é🍃', 'b', 'left'])
})

test('WebTransport is opt-in and uses the same origin and channel authorization checks', async () => {
  const check = async (app: ReturnType<typeof handler>, request = new Request(url)) =>
    (await acceptWebTransport(app, request, pair().server)).status
  expect(await check(handler({}, {}))).toBe(400)
  expect(
    await check(
      handler({}),
      new Request(url, { headers: { origin: 'https://untrusted.example' } }),
    ),
  ).toBe(403)
  expect(await check(handler({ before: [() => new Response(null, { status: 401 })] }))).toBe(401)
  expect(await check(handler({}), new Request(url.replace('https:', 'http:')))).toBe(400)
  expect(
    (await handler({})(new Request(url, { headers: { upgrade: 'webtransport' } }))).status,
  ).toBe(400)
})

test('invalid lengths, prefaces and UTF-8 terminate the session without dispatching a frame', async () => {
  let left = 0
  for (const bytes of [
    [0, 0, 0, 1],
    [0, 0, 0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 255, 255, 255, 255],
    [0, 0, 0, 0, 0, 0, 0, 1, 255],
  ]) {
    const stream = {
      readable: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(bytes))
        },
      }),
      writable: new WritableStream<Uint8Array>(),
    }
    const app = handler({
      leave() {
        left++
      },
    })
    expect((await acceptWebTransport(app, new Request(url), stream)).status).toBe(204)
  }
  expect(left).toBe(4)
})

test('a pending connection bounds queued RPCs and closes on cancellation', async () => {
  let closed = 0
  const transport = webTransport({
    maxQueuedBytes: 64,
    create: () => ({
      ready: new Promise<void>(() => {}),
      closed: new Promise<void>(() => {}),
      close() {
        closed++
      },
      createBidirectionalStream: async () => pair().client,
    }),
  })
  const c = connect<unknown>('chat', { baseUrl, transport, reconnect: false })
  const first = c.call('echo', 1).catch(() => null)
  await expect(c.call('echo', 2)).rejects.toMatchObject({ problem: { status: 413 } })
  c.close()
  expect(await first).toBeNull()
  expect(closed).toBe(1)
  expect(() => webTransport({ maxMessageBytes: -1 })).toThrow()
})

test('the same frame at every truncation point and coalesced frames in one chunk', async () => {
  const text = new TextEncoder().encode('{"t":"emit","e":"sample","d":"é"}')
  const frame = [0, 0, 0, text.length, ...text]
  let count = 0
  const app = handler({
    sample() {
      count++
    },
  })
  const push = async (bytes: number[]) => {
    const stream = {
      readable: new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(Uint8Array.from(bytes))
          c.close()
        },
      }),
      writable: new WritableStream<Uint8Array>(),
    }
    await acceptWebTransport(app, new Request(url), stream)
  }
  const one = [0, 0, 0, 0, ...frame]
  for (let size = 0; size < one.length; size++) {
    await push(one.slice(0, size))
    expect(count).toBe(0)
  }
  await push([...one, ...frame])
  expect(count).toBe(2)
})
