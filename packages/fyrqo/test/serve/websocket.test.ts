/** Node's side of a WebSocket: a client out of reach closes nothing, so the server asks and then lets it go. */
import { afterAll, expect, test } from 'bun:test'
import { connect, createServer, type Socket } from 'node:net'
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
