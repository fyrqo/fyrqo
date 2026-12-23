/**
 * Node's side of a WebSocket. A client out of reach closes nothing, so the server asks and then lets it go. And a
 * message comes in pieces.
 */
import { afterAll, expect, test } from 'bun:test'
import { connect, createServer, Socket } from 'node:net'
import { nodeWebSocket } from '../../src/serve/websocket.ts'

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
  const server = createServer(served)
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

test('the limit counts to the byte, whatever number an app gives', () => {
  const sizes = [69_999, 70_000, 70_000.5, Number.POSITIVE_INFINITY].map((limit) =>
    received(limit, [message(70_000)]),
  )
  expect(sizes).toEqual([[], [70_000], [70_000], [70_000]])
})
