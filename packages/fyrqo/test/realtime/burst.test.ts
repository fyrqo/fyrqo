/**
 * Many calls at once whose answers are large. A client's next message waits while the client has too much to take, so
 * its own calls never close its connection, on any transport.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { createHandler } from '#server'
import {
  acceptWebTransport,
  type Conn,
  resetChannels,
  type UpgradedSocket,
} from '../../src/realtime/index.ts'

const CALLS = 60
const ANSWER = 60_000
/** `realtime.maxQueuedBytes`, by default. */
const LIMIT = 1024 * 1024
/** How many answers wait when the next call has to: those that fill half of the limit, and one of those is over it. */
const FIRST = Math.ceil(LIMIT / 2 / ANSWER)

let handled = 0
let left = 0
beforeEach(() => {
  handled = 0
  left = 0
})
afterEach(resetChannels)

const app = createHandler({
  routes: [],
  manifest: { islands: {}, loader: '' },
  options: {
    realtime: { transports: ['websocket', 'sse', 'webtransport'], maxMessageBytes: LIMIT },
  },
  channels: {
    files: {
      file(_conn: Conn, size: number) {
        handled++
        return 'x'.repeat(size)
      },
      tell: (conn: Conn, size: number) => conn.broadcast('news', 'x'.repeat(size)),
      note: () => {},
      leave() {
        left++
      },
    },
  },
})

const url = 'https://example.org/_fyrqo/ch/files'
const call = (id: number, size = ANSWER) => JSON.stringify({ t: 'rpc', id, m: 'file', d: size })
const calls = Array.from({ length: CALLS }, (_, i) => call(i + 1))
const emit = (e: string, d: unknown) => JSON.stringify({ t: 'emit', e, d })

interface Client {
  /** Sends these at once. */
  send(texts: string[]): unknown
  /** The next frame, which makes room for others. */
  take(): Promise<string>
  leave(): unknown
  /** The code its connection was closed with. */
  code?(): number | undefined
}

/** A WebSocket of a host that tells what waits, and when some of it has gone. */
async function overWebSocket(): Promise<Client> {
  const waits: string[] = []
  const listeners = new Map<string, (e: { data: unknown }) => void>()
  let bufferedAmount = 0
  let drained: (() => void) | undefined
  let code: number | undefined
  const socket: UpgradedSocket = {
    get bufferedAmount() {
      return bufferedAmount
    },
    drained(fn) {
      drained = fn
    },
    addEventListener: (type: string, fn: (e: { data: unknown }) => void) => {
      listeners.set(type, fn)
    },
    send(text) {
      waits.push(text)
      bufferedAmount += text.length
    },
    close(c) {
      code = c
    },
  }
  const upgradeWebSocket = () => ({ socket, response: new Response() })
  await app(new Request(url, { headers: { upgrade: 'websocket' } }), { upgradeWebSocket })
  return {
    send(texts) {
      for (const data of texts) listeners.get('message')?.({ data })
    },
    async take() {
      while (waits.length === 0) await Bun.sleep(1)
      const text = waits.shift() ?? ''
      bufferedAmount -= text.length
      drained?.()
      return text
    },
    leave: () => listeners.get('close')?.({ data: undefined }),
    code: () => code,
  }
}

async function overSse(): Promise<Client> {
  const { body } = await app(new Request(url))
  if (!body) throw new Error('no stream')
  const reader = body.getReader()
  const take = async () => {
    const { value } = await reader.read()
    return new TextDecoder().decode(value).slice('data: '.length, -2)
  }
  const { id, token } = JSON.parse(await take())
  const headers = { 'x-fyrqo-channel-token': token }
  return {
    send: (texts) =>
      app(new Request(`${url}?sid=${id}`, { method: 'POST', headers, body: texts.join('\n') })),
    take,
    leave: () => reader.cancel(),
  }
}

async function overWebTransport(): Promise<Client> {
  const [up, down] = [new TransformStream<Uint8Array>(), new TransformStream<Uint8Array>()]
  void acceptWebTransport(app, new Request(url), { readable: up.readable, writable: down.writable })
  const [reader, writer] = [down.readable.getReader(), up.writable.getWriter()]
  const frame = (text: string) => {
    const bytes = new Uint8Array(4 + text.length)
    new DataView(bytes.buffer).setUint32(0, text.length)
    new TextEncoder().encodeInto(text, bytes.subarray(4))
    return bytes
  }
  void writer.write(frame(''))
  return {
    send(texts) {
      for (const text of texts) writer.write(frame(text)).catch(() => {})
    },
    take: async () => new TextDecoder().decode((await reader.read()).value?.subarray(4)),
    leave: () => Promise.all([reader.cancel(), writer.abort()]),
  }
}

const TRANSPORTS = [
  ['WebSocket', overWebSocket],
  ['SSE', overSse],
  ['WebTransport', overWebTransport],
] as const

/** Time for everything that waits for nothing. */
const settled = () => Bun.sleep(30)

for (const [name, open] of TRANSPORTS) {
  test(`${name}: a call waits while its client has too much to take`, async () => {
    const client = await open()
    await client.send(calls)
    await settled()
    // One more waits in the network of a transport that has one.
    expect(handled).toBeGreaterThanOrEqual(FIRST)
    expect(handled).toBeLessThanOrEqual(FIRST + 1)
    const answered: number[] = []
    while (answered.length < CALLS) {
      const frame = JSON.parse(await client.take())
      if (frame.t === 'rpc') answered.push(frame.id)
    }
    expect(answered).toEqual(Array.from({ length: CALLS }, (_, i) => i + 1))
    expect(client.code?.()).toBeUndefined()
    await client.leave()
    await settled()
    expect(left).toBe(1)
  })

  test(`${name}: an answer may be larger than the room that is left`, async () => {
    const client = await open()
    const sizes = [LIMIT * 0.45, LIMIT * 0.9, LIMIT * 0.45, LIMIT * 0.9].map(Math.floor)
    await client.send(sizes.map((size, i) => call(i, size)))
    const answered: number[] = []
    while (answered.length < sizes.length) {
      await settled()
      const frame = JSON.parse(await client.take())
      if (frame.t === 'rpc') answered.push(frame.d.length)
    }
    expect(answered).toEqual(sizes)
    await client.leave()
  })

  test(`${name}: nothing waits for a client that has left`, async () => {
    const client = await open()
    await client.send(calls)
    await settled()
    await client.leave()
    await settled()
    // A WebTransport stream still has what the server did not read.
    if (name !== 'WebTransport') expect(handled).toBe(CALLS)
    expect(left).toBe(1)
  })
}

test('SSE in the isolate of a Worker: no message waits, for the host may end its request', async () => {
  Object.assign(globalThis, { WebSocketPair: class {} })
  try {
    const client = await overSse()
    await client.send(calls)
    await settled()
    // As many as fill the limit, and the one that is too much.
    expect([handled, left]).toEqual([Math.ceil(LIMIT / ANSWER) + 1, 1])
  } finally {
    Reflect.deleteProperty(globalThis, 'WebSocketPair')
  }
})

test('what others send still waits up to the limit, and then ends the connection', async () => {
  const [client, other] = [await overWebSocket(), await overWebSocket()]
  client.send(calls)
  await settled()
  expect([handled, client.code?.()]).toEqual([FIRST, undefined])
  other.send([emit('tell', LIMIT / 2)])
  await settled()
  expect(client.code?.()).toBeUndefined()
  // Its `hello`, and the news: it hears them too, and has more to say.
  for (let i = 0; i < 2; i++) await other.take()
  other.send([emit('tell', 1)])
  await settled()
  expect([handled, client.code?.(), left]).toEqual([FIRST, 1013, 1])
})

test('messages that wait for that count as those that wait for a handler', async () => {
  const client = await overWebSocket()
  client.send(calls)
  await settled()
  const note = emit('note', 'x'.repeat(ANSWER))
  client.send(Array(17).fill(note))
  expect(client.code?.()).toBeUndefined()
  client.send([note])
  expect(client.code?.()).toBe(1008)
})
