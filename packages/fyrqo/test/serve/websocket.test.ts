/**
 * Node's side of a WebSocket. A client out of reach closes nothing, so the server asks and then lets it go. One that
 * reads slowly stays. And a message comes in pieces.
 */
import { afterAll, expect, test } from 'bun:test'
import { connect, createServer, Socket } from 'node:net'
import { WEBSOCKET_FRAGMENTS } from '../../src/config/defaults.ts'
import { nodeWebSocket, type SocketShim } from '../../src/serve/websocket.ts'

/** Seconds: a client has a third of them to answer. */
const IDLE = 1.5
const PING = 0x89
/** An empty pong, masked as a client's frames are. */
const PONG = Uint8Array.of(0x8a, 0x80, 0, 0, 0, 0)

const ends: (() => void)[] = []
afterAll(() => {
  for (const end of ends) end()
})

/** A client that gets `served` as its socket on the server, and what it hears. */
async function dial(served: (socket: Socket) => void): Promise<Socket> {
  // As `node:http` has its sockets.
  const server = createServer({ allowHalfOpen: true }, served)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const client = connect(typeof address === 'object' && address ? address.port : 0, '127.0.0.1')
  client.on('error', () => {})
  ends.push(() => {
    client.destroy()
    server.close()
  })
  return client
}

/** Opens a WebSocket for a client that answers a ping with `answer`: the pings it got, and when it was let go. */
async function watched(answer?: Uint8Array) {
  const from = performance.now()
  const seen = { pings: 0, gone: 0 }
  const client = await dial((socket) => {
    socket.on('error', () => {})
    nodeWebSocket(socket, Buffer.alloc(0), 1024, IDLE).addEventListener('close', () => {
      seen.gone = (performance.now() - from) / 1000
    })
  })
  client.on('data', (data) => {
    if (data[0] !== PING) return
    seen.pings++
    if (answer) client.write(answer)
  })
  return seen
}

test('a client that answers no ping is let go, one that does stays', async () => {
  const [silent, there] = await Promise.all([watched(), watched(PONG)])
  await Bun.sleep(IDLE * 3000)
  expect(silent.pings).toBe(1)
  expect(silent.gone).toBeGreaterThan(IDLE * 0.9)
  expect(silent.gone).toBeLessThan(IDLE * 2)
  expect(there.pings).toBeGreaterThan(1)
  expect(there.gone).toBe(0)
}, 15_000)

/** The frames of `bytes`: `1000:…` for a text, else what the frame is. */
function frames(bytes: Buffer): string[] {
  const all: string[] = []
  for (let at = 0; at < bytes.length; ) {
    const opcode = (bytes[at] ?? 0) & 0xf
    const short = bytes[at + 1] ?? 0
    const from = at + (short === 126 ? 4 : short === 127 ? 10 : 2)
    const size =
      short === 126
        ? bytes.readUInt16BE(at + 2)
        : short === 127
          ? Number(bytes.readBigUInt64BE(at + 2))
          : short
    at = from + size
    if (opcode === 0x1) all.push(at > bytes.length ? 'cut' : bytes.toString('latin1', from, at))
    else all.push({ 8: 'close', 9: 'ping', 10: 'pong' }[opcode] ?? 'unknown')
  }
  return all
}

/** A client that takes `rate` bytes in a millisecond, until it has `stops` of them. It answers no ping. */
async function slow(rate: number, stops: number, serve: (shim: SocketShim) => void) {
  const from = performance.now()
  const seen = { last: 0, gone: 0 }
  const pieces: Buffer[] = []
  let read = 0
  const client = await dial((socket) => {
    socket.on('error', () => {})
    const shim = nodeWebSocket(socket, Buffer.alloc(0), 1024, IDLE)
    shim.addEventListener('close', () => {
      seen.gone = performance.now() - from
    })
    serve(shim)
  })
  client.on('data', (data) => {
    if (typeof data === 'string') return
    pieces.push(data)
    read += data.length
    seen.last = performance.now() - from
    client.pause()
    if (read < stops) setTimeout(() => client.resume(), data.length / rate)
  })
  return { client, seen, read: () => Buffer.concat(pieces) }
}

test('a client that takes what waits for it is there, however long that takes', async () => {
  const COUNT = 500
  const all = (shim: SocketShim) => {
    for (let i = 0; i < COUNT; i++) shim.send(`${i}:`.padEnd(60_000))
  }
  const ended = async ({ seen }: { seen: { gone: number } }) => {
    while (!seen.gone) await Bun.sleep(20)
  }
  const [reads, stops] = await Promise.all([
    slow(8_000, Number.POSITIVE_INFINITY, all),
    slow(8_000, 8_000_000, all),
  ])
  await Promise.all([ended(reads), ended(stops)])
  const texts = frames(reads.read()).filter((frame) => frame !== 'ping')
  expect(texts.map((text) => Number.parseInt(text, 10))).toEqual(
    Array.from({ length: COUNT }, (_, i) => i),
  )
  expect(reads.seen.last).toBeGreaterThan(IDLE * 2000)
  // One that takes nothing any more is let go.
  expect(stops.seen.gone - stops.seen.last).toBeLessThan(IDLE * 2000)
}, 30_000)

test('what waits for a slow client arrives in its order, and before the end of the connection', async () => {
  const COUNT = 3000
  const size = (i: number) => (i % 100 ? 20 : 400_000)
  for (const end of ['server', 'client'] as const) {
    let waits = 0
    const { client, read } = await slow(20_000, Number.POSITIVE_INFINITY, (shim) => {
      for (let i = 0; i < COUNT; i++) shim.send(`${i}:`.padEnd(size(i)))
      setTimeout(() => {
        waits = shim.bufferedAmount
        if (end === 'server') shim.close(1000, 'bye')
      }, 100)
    })
    const closed = new Promise((resolve) => client.once('close', resolve))
    for (let i = 0; i < 10; i++) client.write(Uint8Array.of(0x89, 0x80, 0, 0, 0, 0))
    if (end === 'client') setTimeout(() => client.end(), 150)
    await closed
    expect(waits).toBeGreaterThan(1_000_000)
    const seen = frames(read())
    const texts = seen.filter((frame) => frame !== 'pong' && frame !== 'close')
    expect(texts.map((text) => [Number.parseInt(text, 10), text.length])).toEqual(
      Array.from({ length: COUNT }, (_, i) => [i, size(i)]),
    )
    expect(seen).toContain('pong')
    expect(seen.at(-1) === 'close').toBe(end === 'server')
  }
}, 30_000)

/** A message of `size` letters in one frame, as a client sends it. The key that masks it is all zeros. */
function message(size: number): Buffer {
  const head = Buffer.alloc(14)
  head.set([0x81, 0x80 | 127])
  head.writeBigUInt64BE(BigInt(size), 2)
  return Buffer.concat([head, Buffer.alloc(size, 'a')])
}

/** The sizes of the messages the app gets when these pieces come. */
function received(limit: number, pieces: readonly Buffer[]): number[] {
  const socket = new Socket()
  const sizes: number[] = []
  nodeWebSocket(socket, Buffer.alloc(0), limit).addEventListener('message', ({ data }) =>
    sizes.push(String(data).length),
  )
  for (const piece of pieces) socket.emit('data', piece)
  socket.destroy()
  return sizes
}

test('a large message is not copied again for every piece of it', () => {
  const size = 8 * 1024 * 1024
  const whole = message(size)
  const late = 5000
  const pieces = [whole.subarray(0, -late)]
  for (let at = whole.length - late; at < whole.length; at++)
    pieces.push(whole.subarray(at, at + 1))
  const from = performance.now()
  expect(received(size, pieces)).toEqual([size])
  expect(performance.now() - from).toBeLessThan(2000)
})

test('a message comes in a limited number of frames, also when they are empty', () => {
  /** One letter in the first of `count` frames, and nothing in the others. */
  const inFrames = (count: number) =>
    Array.from({ length: count }, (_, i) => {
      const last = i === count - 1 ? 0x80 : 0
      return Buffer.from(i === 0 ? [last | 1, 0x81, 0, 0, 0, 0, 0x61] : [last, 0x80, 0, 0, 0, 0])
    })
  expect(received(1024, inFrames(WEBSOCKET_FRAGMENTS))).toEqual([1])
  expect(received(1024, inFrames(WEBSOCKET_FRAGMENTS + 1))).toEqual([])
})

test('the limit counts to the byte, whatever number an app gives', () => {
  const sizes = [69_999, 70_000, 70_000.5, Number.POSITIVE_INFINITY].map((limit) =>
    received(limit, [message(70_000)]),
  )
  expect(sizes).toEqual([[], [70_000], [70_000], [70_000]])
})
