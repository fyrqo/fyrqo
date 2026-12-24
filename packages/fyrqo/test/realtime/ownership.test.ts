import { expect, test } from 'bun:test'
import {
  type Conn,
  Hub,
  open,
  serveChannel,
  type UpgradedSocket,
} from '../../src/realtime/server.ts'

const url = new URL('https://host/_fyrqo/ch/feed?room=private')
const defaults = { maxMessageBytes: 65536, heartbeat: 60000, transports: ['websocket'] }
const request = new Request(url, { headers: { upgrade: 'websocket' } })

test('a URL cannot subscribe to a private room, a peer address or a closed session', async () => {
  const hub = new Hub()
  const opened = await open('feed', {}, {}, url, undefined, hub)
  if (opened instanceof Response) throw new Error('join failed')
  const sent: string[] = []
  opened.attach((text) => sent.push(text))
  const conn = opened.conn()
  conn.join('conn:other')
  for (const room of ['private', 'conn:other']) {
    conn.to(room).emit('private', 'secret')
    expect(hub.presence(room)).toEqual([])
  }
  expect(sent).toHaveLength(1)
  conn.join('allowed')
  expect(hub.presence('allowed')).toHaveLength(1)
  await hub.close(opened)
  conn.join('late')
  expect(hub.presence('late')).toEqual([])
})

test('failed and overflowing WebSocket handoffs cannot retain sessions', async () => {
  const hub = new Hub()
  const args = { name: 'feed', url, request, locals: {}, hub, defaults }
  let leaves = 0
  const mod = {
    async join(conn: Conn) {
      await Promise.resolve()
      conn.join('room')
    },
    leave() {
      leaves++
    },
  }
  const aborted = await serveChannel({
    ...args,
    mod,
    upgrade() {
      throw new Error('connection closed')
    },
  })
  expect(aborted.status).toBe(400)
  expect(hub.sessions.size).toBe(0)
  expect(hub.presence('room')).toEqual([])
  expect(leaves).toBe(1)
  const full = await serveChannel({
    ...args,
    mod: {
      join(conn: Conn) {
        for (let i = 0; i < 2; i++) conn.emit('hello', 'x'.repeat(1000))
      },
    },
    options: { maxQueuedBytes: 256 },
    upgrade() {
      throw new Error('unused')
    },
  })
  expect(full.status).toBe(503)
  expect(hub.sessions.size).toBe(0)
  let code: number | undefined
  const socket: UpgradedSocket = {
    bufferedAmount: 257,
    addEventListener() {},
    send() {
      throw new Error('buffered')
    },
    close(c) {
      code = c
    },
  }
  await serveChannel({
    ...args,
    mod,
    options: { maxQueuedBytes: 256 },
    upgrade: () => ({ socket, response: new Response() }),
  })
  expect(code).toBe(1013)
  expect(hub.sessions.size).toBe(0)
})
