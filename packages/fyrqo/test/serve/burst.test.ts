/**
 * Many calls at once with large answers, to a client that reads late. Each host tells a channel when its client has
 * taken something, and the calls wait for that. `test/realtime/burst.test.ts` has the rule itself.
 */
import { afterAll, expect, test } from 'bun:test'
import { connect } from 'node:net'
import { join } from 'node:path'
import { CHANNEL_TOKEN_HEADER } from '../../src/realtime/protocol.ts'
import { endProcesses, RUNTIMES, serveProcess, until } from './processes.ts'

afterAll(endProcesses)

/** More than the system's own buffers take, together with what may wait in the server. */
const CALLS = 400
const ANSWER = 60_000
const PATH = '/_fyrqo/ch/files'
const calls = Array.from({ length: CALLS }, (_, id) => `{"t":"rpc","id":${id},"m":"file"}`)

const app = `(await import(${JSON.stringify(join(import.meta.dir, '../../src/server/index.ts'))})).createHandler({
  routes: [],
  manifest: { islands: {}, loader: '' },
  channels: { files: { file: () => 'x'.repeat(${ANSWER}) } },
})`

/** A client on a bare socket, once it has its `hello`, and what it got. */
async function dial(port: number, headers: string[] = []) {
  const seen = { text: '', ended: false }
  const socket = connect(port, '127.0.0.1')
  socket.on('error', () => {})
  socket.on('close', () => {
    seen.ended = true
  })
  socket.on('data', (data) => {
    seen.text += data.toString('latin1')
  })
  const head = [`GET ${PATH} HTTP/1.1`, 'Host: 127.0.0.1', ...headers, '', '']
  socket.write(head.join('\r\n'))
  await until(() => seen.text.includes('"hello"'))
  return { socket, seen }
}

type Send = (client: Awaited<ReturnType<typeof dial>>, url: string) => unknown

const TRANSPORTS: [name: string, headers: string[], send: Send][] = [
  [
    'WebSocket',
    ['Connection: Upgrade', 'Upgrade: websocket', 'Sec-WebSocket-Version: 13'].concat(
      `Sec-WebSocket-Key: ${Buffer.alloc(16, 1).toString('base64')}`,
    ),
    // Short frames, masked with zeros.
    ({ socket }) =>
      socket.write(
        calls.map((c) => `\x81${String.fromCharCode(0x80 | c.length)}\0\0\0\0${c}`).join(''),
        'latin1',
      ),
  ],
  [
    'SSE',
    [],
    ({ seen }, url) => {
      const [, id = '', token = ''] = /"id":"([^"]+)","token":"([^"]+)"/.exec(seen.text) ?? []
      const headers = { [CHANNEL_TOKEN_HEADER]: token }
      return fetch(`${url}${PATH}?sid=${id}`, { method: 'POST', headers, body: calls.join('\n') })
    },
  ],
]

for (const runtime of RUNTIMES)
  test(`${runtime}: every call of a burst is answered, in order`, async () => {
    const server = await serveProcess(runtime, app, { workers: 1 })
    await server.pids(1)
    for (const [name, headers, send] of TRANSPORTS) {
      const client = await dial(server.port, headers)
      client.socket.pause()
      await send(client, server.url)
      await Bun.sleep(300)
      client.socket.resume()
      await until(() => client.seen.ended || client.seen.text.length > CALLS * ANSWER, 10_000)
      const answered = [...client.seen.text.matchAll(/"id":(\d+),/g)].map(([, id]) => Number(id))
      expect([name, answered]).toEqual([name, calls.map((_, id) => id)])
      expect([name, client.seen.ended]).toEqual([name, false])
      client.socket.destroy()
    }
  }, 60_000)
