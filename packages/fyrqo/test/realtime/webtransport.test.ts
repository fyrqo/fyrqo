import { afterEach, expect, jest, test } from 'bun:test'
import { REALTIME_CLOSE_TIMEOUT } from '#config/defaults'
import { s } from '#openapi'
import { createHandler } from '#server'
import {
  acceptWebTransport,
  type ChannelModule,
  type Conn,
  channel,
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
    history: () => 'é'.repeat(50_000),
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
    // One message of a client has a limit, and an answer has none, as over every transport.
    expect(await c.call('history')).toBe('é'.repeat(50_000))
    const large = c.call('echo', 'x'.repeat(70_000))
    await expect(large).rejects.toMatchObject({ problem: { status: 413 } })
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

test('a client that sends no more still gets its answers, then the stream ends and leave runs', async () => {
  const calls = Array.from({ length: 10 }, (_, i) => ({ t: 'rpc', id: i + 1, m: 'echo', d: i }))
  /** The host's side of a stream whose client has sent all calls. `log`: what the client gets, and the end. */
  const last = async (write: () => Promise<void>) => {
    const log: string[] = []
    const app = handler({
      echo(conn: Conn, data: unknown) {
        // The channel goes on sending while the last answers are on their way.
        setTimeout(() => conn.emit('news', data), 3)
        return data
      },
      leave: () => void log.push('left'),
    })
    const stream = {
      readable: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(4))
          for (const call of calls) {
            const text = new TextEncoder().encode(JSON.stringify(call))
            controller.enqueue(Uint8Array.of(0, 0, 0, text.length, ...text))
          }
          controller.close()
        },
      }),
      writable: new WritableStream<Uint8Array>({
        async write(bytes) {
          await write()
          log.push(new TextDecoder().decode(bytes.subarray(4)))
        },
        close: () => void log.push('closed'),
        abort: () => void log.push('aborted'),
      }),
    }
    expect((await acceptWebTransport(app, new Request(url), stream)).status).toBe(204)
    return log
  }
  const [hello, ...rest] = await last(() => Bun.sleep(1))
  expect(hello).toStartWith('{"t":"hello"')
  expect(rest).toEqual([
    ...calls.map(({ id, d }) => JSON.stringify({ t: 'rpc', id, d })),
    'closed',
    'left',
  ])

  jest.useFakeTimers()
  try {
    // One that takes nothing keeps its session for the deadline only.
    const stuck = last(() => new Promise(() => {}))
    for (let i = 0; i < 200; i++) await Promise.resolve()
    jest.advanceTimersByTime(REALTIME_CLOSE_TIMEOUT)
    expect(await stuck).toEqual(['left'])
  } finally {
    jest.useRealTimers()
  }
})

const notes = channel({
  client: { say: s.string() },
  server: {},
  rpc: { slow: { input: s.string(), output: s.string() } },
})

/**
 * A channel that takes a moment for each message, behind sessions like a browser's. `log`: what the channel
 * heard, and what the client did to its sessions, in order.
 */
function noted() {
  const log: string[] = []
  const app = handler({
    contract: notes,
    join() {
      log.push('joined')
    },
    async say(_conn: Conn, text: string) {
      await Bun.sleep(1)
      log.push(text)
    },
    async slow(_conn: Conn, text: string) {
      await Bun.sleep(1)
      log.push(text)
      return `${text}!`
    },
    leave() {
      log.push('left')
    },
  })
  const create = (path: string) => {
    const { client, server } = pair()
    const served = acceptWebTransport(app, new Request(path), server)
    const { readable, writable } = client
    const writer = writable.getWriter()
    return {
      ready: Promise.resolve(),
      // The host closes the session once the stream has ended.
      closed: served,
      createBidirectionalStream: async () => ({
        readable,
        writable: new WritableStream<Uint8Array>({
          write: (bytes) => writer.write(bytes),
          close: () => writer.close(),
          async abort() {
            log.push('aborted')
            await writer.abort()
          },
        }),
      }),
      close() {
        log.push('closed')
      },
    }
  }
  return { log, create }
}

const until = async (done: () => boolean) => {
  for (let i = 0; i < 400 && !done(); i++) await Bun.sleep(5)
}

test('what was sent just before close() arrives, and only then the session ends', async () => {
  const { log, create } = noted()
  const c = connect<typeof notes>('chat', { transport: webTransport({ create }), baseUrl })
  await until(() => c.state === 'open')
  c.emit('say', 'one')
  c.emit('say', 'two')
  const call = c.call('slow', 'three').catch((e: unknown) => e)
  c.close()
  // The caller waits for nothing: the rest happens behind it.
  expect(c.state).toBe('closed')
  expect(await call).toMatchObject({ problem: { status: 503 } })
  c.emit('say', 'late')
  await until(() => log.length === 6)
  expect(log.slice(0, 4)).toEqual(['joined', 'one', 'two', 'three'])
  expect(log.slice(4).sort()).toEqual(['closed', 'left'])
})

/** Knows how many functions listen, also where a browser test before has replaced the runtime's own class. */
class Counted extends EventTarget {
  readonly heard = new Set<EventListenerOrEventListenerObject>()

  override addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: AddEventListenerOptions | boolean,
  ): void {
    super.addEventListener(type, listener, options)
    if (!listener) return
    this.heard.add(listener)
    const over = typeof options === 'object' ? options.signal : undefined
    over?.addEventListener('abort', () => this.heard.delete(listener))
  }
}

/** A browser's page, as far as the client looks at it. The app's own functions hear of its end, too. */
function browserPage() {
  const { document: before, addEventListener } = globalThis
  const [window, document] = [new Counted(), Object.assign(new Counted(), { hidden: false })]
  Object.assign(globalThis, { document, addEventListener: window.addEventListener.bind(window) })
  return {
    window,
    document,
    /** The visitor closes it, or goes to another one: what a browser tells it then. */
    goes() {
      window.dispatchEvent(new Event('pagehide'))
      if (document.hidden) return
      document.hidden = true
      document.dispatchEvent(new Event('visibilitychange'))
    },
    listeners: () => [window.heard.size, document.heard.size],
    [Symbol.dispose]: () => void Object.assign(globalThis, { document: before, addEventListener }),
  }
}

test('a session ends with its page, behind the last messages of that, and a page that comes back has a new one', async () => {
  using page = browserPage()
  const { log, create } = noted()
  const c = connect<typeof notes>('chat', {
    transport: webTransport({ create }),
    baseUrl,
    reconnect: { min: 1 },
  })
  expect(page.listeners()).toEqual([0, 0])
  await until(() => c.state === 'open')
  // From an island that starts later than the connection.
  page.window.addEventListener('pagehide', () => c.emit('say', 'one'))
  page.document.addEventListener('visibilitychange', () => c.emit('say', 'two'))
  page.goes()
  expect(log).toEqual(['joined'])
  await until(() => log.length === 6 && c.state === 'open')
  expect(log.slice(0, 3)).toEqual(['joined', 'one', 'two'])
  // The client closes the session when the server has ended the stream, and nothing was aborted.
  expect(log.slice(3).sort()).toEqual(['closed', 'joined', 'left'])
  expect(page.listeners()).toEqual([2, 1])
  c.close()
  await until(() => log.length === 8)
  expect(page.listeners()).toEqual([1, 1])
})

test('a page that was hidden already ends its session, too, behind the functions the app added at first', async () => {
  using page = browserPage()
  const { log, create } = noted()
  const c = connect<typeof notes>('chat', {
    transport: webTransport({ create }),
    baseUrl,
    reconnect: false,
  })
  page.window.addEventListener('pagehide', () => c.emit('say', 'last'))
  await until(() => c.state === 'open')
  page.document.hidden = true
  page.goes()
  await until(() => log.length === 4)
  expect(log.slice(0, 2)).toEqual(['joined', 'last'])
  expect([log.slice(2).sort(), c.state]).toEqual([['closed', 'left'], 'closed'])
})

test('a server that takes no more of the last messages is left at the deadline, with nothing aborted', async () => {
  jest.useFakeTimers()
  try {
    const log: string[] = []
    let hello = (): void => {}
    let take = (): void => {}
    const create = () => ({
      ready: Promise.resolve(),
      closed: new Promise<void>(() => {}),
      createBidirectionalStream: async () => ({
        readable: new ReadableStream<Uint8Array>({
          start(controller) {
            const text = new TextEncoder().encode('{"t":"hello","id":"a"}')
            hello = () => controller.enqueue(Uint8Array.of(0, 0, 0, text.length, ...text))
          },
          cancel: () => void log.push('cancelled'),
        }),
        writable: new WritableStream<Uint8Array>({
          // The four bytes that open the stream are taken, and the next ones when the test says so.
          write: (bytes) =>
            bytes.length === 4
              ? undefined
              : new Promise((resolve) => {
                  take = resolve
                }),
          abort: () => void log.push('aborted'),
        }),
      }),
      close: () => void log.push('closed'),
    })
    const settled = async () => {
      for (let i = 0; i < 20; i++) await Promise.resolve()
    }
    const c = connect<typeof notes>('chat', { transport: webTransport({ create }), baseUrl })
    await settled()
    hello()
    await settled()
    expect(c.state).toBe('open')
    c.emit('say', 'one')
    c.emit('say', 'two')
    await settled()
    c.close()
    jest.advanceTimersByTime(REALTIME_CLOSE_TIMEOUT - 1)
    // It is slow, and still there: the time starts again.
    take()
    await settled()
    jest.advanceTimersByTime(REALTIME_CLOSE_TIMEOUT - 1)
    expect(log).toEqual([])
    jest.advanceTimersByTime(1)
    expect(log).toEqual(['closed'])
  } finally {
    jest.useRealTimers()
  }
})

test('a burst over the queue limit arrives whole and in order, the rest over the next connection', async () => {
  const { log, create } = noted()
  const problems: unknown[] = []
  const c = connect<typeof notes>('chat', {
    transport: webTransport({ create, maxQueuedBytes: 400 }),
    baseUrl,
    reconnect: { min: 1 },
  })
  c.onError((problem) => problems.push(problem))
  await until(() => c.state === 'open')
  const texts = Array.from({ length: 12 }, (_, i) => `message ${i}`)
  const answer = c.call('slow', 'first')
  for (const text of texts) c.emit('say', text)
  // The server took it before the stream ended, so its answer comes as well.
  expect(await answer).toBe('first!')
  await until(() => log.includes('message 11'))
  c.close()
  await until(() => log.length === texts.length + 7)
  const said = log.filter((line) => line.startsWith('message'))
  expect(said).toEqual(texts)
  // Two sessions, each ended once and by the client, and nothing was aborted.
  expect(log.filter((line) => !line.startsWith('message')).sort()).toEqual([
    'closed',
    'closed',
    'first',
    'joined',
    'joined',
    'left',
    'left',
  ])
  expect(problems).toEqual([])
})
