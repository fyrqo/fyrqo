/**
 * WebSockets through a server in Duoryn (`duoryn-suite.ts`): the app behind it opens, checks and ends them, and a visitor
 * sees what they see without the program.
 */
import { expect, test } from 'bun:test'
import type { ChildProcess } from 'node:child_process'
import { createConnection, type Socket } from 'node:net'
import { s } from '../../packages/fyrqo/src/openapi/index.ts'
import { channel, connect } from '../../packages/fyrqo/src/realtime/index.ts'
import { WAITING } from './duoryn-load.ts'

/** Larger than any buffer on the way. */
const LARGE = 1_000_000

/** As in `src/channels/chat.ts` of the app. */
const contract = channel({
  client: { send: s.object({ text: s.string() }) },
  server: { message: s.object({ text: s.string() }) },
  rpc: { twice: { input: s.object({ n: s.number() }), output: s.number() } },
})

export const SOCKET_FILES = {
  'src/channels/chat.ts': `import { s } from 'fyrqo/openapi'
import { type Conn, channel } from 'fyrqo/realtime'
export const contract = channel({
  client: { send: s.object({ text: s.string() }) },
  server: { message: s.object({ text: s.string() }) },
  rpc: { twice: { input: s.object({ n: s.number() }), output: s.number() } },
})
export const join = (conn: Conn) => conn.join('all')
export const send = (conn: Conn<typeof contract>, msg: { text: string }) =>
  conn.emit('message', { text: msg.text })
export const twice = (_conn: Conn, input: { n: number }) => input.n * 2
`,
  'src/channels/few.ts': `import { s } from 'fyrqo/openapi'
import { type Conn, channel } from 'fyrqo/realtime'
export const contract = channel({ rpc: { ask: { input: s.string(), output: s.string() } } })
export const connections = { limit: 2 }
export const ask = (_conn: Conn, question: string) => question
`,
  'src/channels/closed.ts': `import { type Conn, channel } from 'fyrqo/realtime'
import { error } from 'fyrqo/server'
export const contract = channel({})
export const join = (_conn: Conn) => {
  throw error(401, 'Sign in')
}
`,
}
/** A line of the app's config. */
export const SOCKET_CONFIG = `realtime: { maxMessageBytes: ${LARGE + 100} },`

interface Server {
  url: string
  child: ChildProcess
}

const KEY = 'dGhlIHNhbXBsZSBub25jZQ=='
const ASKS = `connection: Upgrade\r\nupgrade: websocket\r\nsec-websocket-version: 13\r\nsec-websocket-key: ${KEY}\r\n`

/** A frame of a client. `end`: whether it is the last one of its message. */
function frame(kind: number, text: string, end = true): Buffer<ArrayBuffer> {
  const data = Buffer.from(text)
  const mask = Buffer.from([7, 77, 177, 200])
  const size =
    data.length < 126
      ? Buffer.from([128 | data.length])
      : Buffer.from([254, data.length >> 8, data.length & 255])
  const masked = data.map((byte, i) => byte ^ (mask[i % 4] ?? 0))
  return Buffer.concat([Buffer.from([(end ? 128 : 0) | kind]), size, mask, masked])
}
const TEXT = 1
const CLOSE = 8
const PING = 9

interface Raw {
  socket: Socket
  got: () => string
  closed: Promise<string>
}

/** A connection that asks for a WebSocket with these header lines and sends `then` right behind them. */
function raw({ url }: Server, path: string, headers = ASKS, then = Buffer.alloc(0)): Raw {
  const socket = createConnection(Number(new URL(url).port), '127.0.0.1')
  let got = ''
  socket.on('data', (data) => (got += data.toString('latin1')))
  socket.on('error', () => {})
  socket.write(
    Buffer.concat([Buffer.from(`GET ${path} HTTP/1.1\r\nhost: a\r\n${headers}\r\n`), then]),
  )
  const closed = new Promise<string>((done) => socket.on('close', () => done(got)))
  return { socket, got: () => got, closed }
}

/** Waits for the head of the answer, and gives it without what differs each time. */
async function headOf(one: Raw, until: Until): Promise<string[]> {
  await until(() => one.got().includes('\r\n\r\n'), 'the head of the answer is there')
  const [first = '', ...lines] = one.got().slice(0, one.got().indexOf('\r\n\r\n')).split('\r\n')
  // A length of 0 says the same as none in an answer that closes.
  const names =
    /^(content-length: 0$|(date|x-request-id|keep-alive|connection|retry-after|ratelimit[a-z-]*):)/
  const kept = lines.map((line) => line.replace(/^[^:]+/, (name) => name.toLowerCase()))
  return [first.slice(0, 12), ...kept.filter((line) => !names.test(line)).sort()]
}

type Until = (is: () => boolean | Promise<boolean>, what: string) => Promise<void>

const CHAT = '/_fyrqo/ch/chat'
const refused: Record<string, [string, string?]> = {
  'a page of another site': [CHAT, `origin: http://other.example\r\n${ASKS}`],
  'a channel that refuses in its `join`': ['/_fyrqo/ch/closed'],
  'a channel that is not there': ['/_fyrqo/ch/none'],
  'another version of the protocol': [CHAT, ASKS.replace('13', '7')],
}

/**
 * `servers`: the program, and the server behind it alone. `start`: a program of its own, which can open so many files.
 * `dies`: whether the app can end without the program.
 */
export function socketTests<S extends Server>(
  servers: () => { duo: S; alone: S },
  start: (files?: number) => Promise<S>,
  until: Until,
  dies: boolean,
): void {
  test('a channel goes over a WebSocket, both ways, with large messages', async () => {
    const chat = connect<typeof contract>('chat', { baseUrl: servers().duo.url })
    const heard: string[] = []
    chat.on('message', ({ text }) => heard.push(text))
    expect(await chat.rpc.twice({ n: 21 })).toBe(42)
    expect(chat.transport).toBe('websocket')
    const texts = ['hello', 'über ☕ '.repeat(LARGE / 20), 'x'.repeat(LARGE), 'end']
    for (const text of texts) chat.emit('send', { text })
    await until(() => heard.length === texts.length, 'all messages come back')
    expect(heard.map((text, i) => text === texts[i])).toEqual(texts.map(() => true))
    chat.close()
  }, 20_000)

  test('messages in several frames, with others between them, and a first one that comes early', async () => {
    const said = JSON.stringify({ t: 'emit', e: 'send', d: { text: 'in parts' } })
    const parts = Buffer.concat([
      frame(TEXT, said.slice(0, 9), false),
      frame(PING, 'still there?'),
      frame(0, said.slice(9, 20), false),
      frame(0, said.slice(20)),
    ])
    const { duo, alone } = servers()
    const all = await Promise.all(
      [duo, alone].map(async (server) => {
        // The first message right behind the request, the others byte by byte.
        const one = raw(server, CHAT, ASKS, frame(TEXT, '{"t":"ping"}'))
        await until(() => one.got().includes('{"t":"pong"}'), 'the early message is answered')
        for (const byte of parts) {
          one.socket.write(Buffer.from([byte]))
          await Bun.sleep(1)
        }
        await until(() => one.got().includes('in parts'), 'the message is whole')
        expect(one.got()).toContain('\x8a\x0cstill there?')
        one.socket.write(frame(CLOSE, '\x03\x04bye'))
        const got = await one.closed
        return got.slice(got.indexOf('in parts'))
      }),
    )
    expect(all[0]).toBe(all[1] ?? '')
  }, 20_000)

  test('the handshake is that of the server behind, and so is each refusal', async () => {
    const { duo, alone } = servers()
    const both = (path: string, headers?: string): Promise<string[][]> =>
      Promise.all(
        [duo, alone].map(async (server) => {
          const one = raw(server, path, headers)
          const head = await headOf(one, until)
          one.socket.destroy()
          return head
        }),
      )
    const [opened, wanted] = await both(CHAT)
    expect(opened).toContain('sec-websocket-accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=')
    expect(opened).toEqual(wanted ?? [])
    // Not every server insists on `Connection`.
    const [without, same] = await both(CHAT, ASKS.replace(/^.*?\r\n/, ''))
    expect(without).toEqual(same ?? [])
    for (const [name, [path, headers]] of Object.entries(refused)) {
      const [got, want] = await both(path, headers)
      expect([name, got]).toEqual([name, want])
      expect([name, got?.[0]]).toEqual([name, expect.stringMatching(/^HTTP\/1\.1 4/)])
    }
  }, 20_000)

  test('a message past the limit of its size ends as it does without the program', async () => {
    const { duo, alone } = servers()
    const codes = await Promise.all(
      [duo, alone].map(({ url }) => {
        const socket = new WebSocket(`${url.replace('http', 'ws')}${CHAT}`)
        // (The status, and not its digits: the id of a connection may have those too.)
        let told = false
        socket.onmessage = (event) => {
          told = String(event.data).includes('"status":413')
          if (told) socket.close(4000)
        }
        socket.onopen = () => socket.send('y'.repeat(2 * LARGE))
        return new Promise((done) => {
          socket.onclose = ({ code }) => done([code, told])
        })
      }),
    )
    expect(codes[0]).toEqual(codes[1])
  }, 20_000)

  test('a visitor who leaves makes room for the next one, also without a goodbye', async () => {
    const { duo } = servers()
    const few = '/_fyrqo/ch/few'
    const one = raw(duo, few)
    const two = raw(duo, few)
    for (const each of [one, two]) expect((await headOf(each, until))[0]).toBe('HTTP/1.1 101')
    const third = raw(duo, few)
    expect((await headOf(third, until))[0]).toBe('HTTP/1.1 429')
    third.socket.destroy()
    one.socket.destroy()
    await until(async () => {
      const next = raw(duo, few)
      const [status] = await headOf(next, until)
      next.socket.destroy()
      return status === 'HTTP/1.1 101'
    }, 'there is room again')
    two.socket.destroy()
  }, 20_000)

  test.skipIf(!dies)(
    'JavaScript that ends takes its WebSockets with it, and the client connects again',
    async () => {
      const server = await start()
      const chat = connect<typeof contract>('chat', { baseUrl: server.url })
      expect(await chat.rpc.twice({ n: 1 })).toBe(2)
      const rest = raw(server, CHAT)
      await headOf(rest, until)
      await fetch(`${server.url}/api/slow`, { method: 'POST' })
      await rest.closed
      await until(
        () =>
          chat.rpc.twice({ n: 2 }).then(
            (n) => n === 4,
            () => false,
          ),
        'the client is there again',
      )
      chat.close()
    },
    30_000,
  )

  test('a stop ends WebSockets and streams at once', async () => {
    const server = await start()
    const socket = new WebSocket(`${server.url.replace('http', 'ws')}${CHAT}`)
    await new Promise((done) => (socket.onopen = done))
    const code = new Promise<number>((done) => (socket.onclose = (event) => done(event.code)))
    const stream = await fetch(`${server.url}${CHAT}`, { headers: { accept: 'text/event-stream' } })
    const from = performance.now()
    const exit = new Promise((done) => server.child.once('exit', done))
    server.child.kill('SIGTERM')
    // The goodbye of the app behind it.
    expect(await code).toBe(1001)
    expect(await stream.text()).toContain('"hello"')
    expect(performance.now() - from).toBeLessThan(900)
    expect(await exit).toBe(0)
  }, 20_000)

  test('more can be open than requests may wait', async () => {
    const server = await start()
    const all: Raw[] = []
    while (all.length < WAITING + 200) {
      const some = Array.from({ length: 200 }, () => raw(server, CHAT))
      for (const one of some) expect((await headOf(one, until))[0]).toBe('HTTP/1.1 101')
      all.push(...some)
    }
    expect((await fetch(`${server.url}/api/hello`)).status).toBe(200)
    expect((await fetch(`${server.url}/api/who`)).status).toBe(200)
    for (const { socket } of all) socket.destroy()
  }, 60_000)

  test('the files that the system allows are the limit, which leaves places for requests', async () => {
    // Each takes two of them: one for the visitor and one for the app.
    const files = 2048
    const server = await start(files)
    const most = (files / 2) * 0.75
    const all: Raw[] = []
    const statuses: string[] = []
    // As many at once as a server may have to open after a restart, until some are refused.
    while (!statuses.includes('HTTP/1.1 503') && all.length < files / 2) {
      const some = Array.from({ length: 200 }, () => raw(server, CHAT))
      for (const one of some) statuses.push((await headOf(one, until))[0] ?? '')
      all.push(...some)
    }
    const open = statuses.filter((status) => status === 'HTTP/1.1 101').length
    expect(open).toBeGreaterThanOrEqual(most)
    expect(open).toBeLessThan(files / 2)
    const over = all[statuses.indexOf('HTTP/1.1 503')]
    expect(over?.got()).toMatch(/retry-after: 1/i)
    // Others are answered as before, and the ones that are open work.
    expect((await fetch(`${server.url}/api/hello`)).status).toBe(200)
    expect((await fetch(`${server.url}/api/who`)).status).toBe(200)
    const first = all[0]
    first?.socket.write(frame(TEXT, '{"t":"ping"}'))
    await until(() => first?.got().includes('{"t":"pong"}') === true, 'an open one is answered')
    for (const { socket } of all) socket.destroy()
    await until(async () => {
      const next = raw(server, CHAT)
      const [status] = await headOf(next, until)
      next.socket.destroy()
      return status === 'HTTP/1.1 101'
    }, 'there is room again')
  }, 60_000)
}
