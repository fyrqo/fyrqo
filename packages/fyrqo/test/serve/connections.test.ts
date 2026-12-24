/**
 * What the servers do with a connection when its client is slow, silent, or sends what nobody reads. Over real
 * sockets, on every TypeScript host.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { connect as connectHttp2, constants } from 'node:http2'
import { connect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import { text } from 'node:stream/consumers'
import { connect as connectTls } from 'node:tls'
import { connect as connectChannel } from '../../src/realtime/client.ts'
import { CHANNEL_TOKEN_HEADER } from '../../src/realtime/protocol.ts'
import { serveBun } from '../../src/serve/hosts/bun.ts'
import { serveNode } from '../../src/serve/hosts/node.ts'
import type { ServeOptions } from '../../src/serve/types.ts'
import { app, LARGE, WAYS } from './connections-app.ts'

const work = mkdtempSync(join(tmpdir(), 'fyrqo-connections-'))
afterAll(() => rmSync(work, { recursive: true, force: true }))

/** With one file of the size of the app's `/large`. */
const files = join(work, 'files')
mkdirSync(files)
writeFileSync(join(files, 'large.bin'), new Uint8Array(LARGE))

const OPTS: ServeOptions = {
  port: 0,
  host: '127.0.0.1',
  shutdown: { signals: false, timeout: 200 },
}

/** A certificate for `localhost`, made by `openssl` (on every CI image). */
const cert = join(work, 'cert.pem')
const key = join(work, 'key.pem')
const openssl = Bun.spawnSync(
  ['openssl', 'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes']
    .concat(['-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost'])
    .concat(['-addext', 'subjectAltName=DNS:localhost']),
  { stderr: 'ignore' },
)

interface Host {
  port: number
  stop(): unknown
}

/** The app in a Node process of its own, bundled as the Node adapter ships it. */
let bundle: Promise<string> | undefined
async function realNode(options: ServeOptions): Promise<Host> {
  bundle ??= Bun.build({
    entrypoints: [join(import.meta.dir, 'connections-app.ts')],
    outdir: work,
    target: 'node',
    naming: 'app.mjs',
  }).then((built) => {
    if (!built.success) throw new Error(built.logs.join('\n'))
    return join(work, 'app.mjs')
  })
  const node = Bun.spawn([Bun.which('node') ?? 'node', await bundle, JSON.stringify(options)], {
    stdout: 'pipe',
    stderr: 'inherit',
  })
  let out = ''
  for await (const piece of node.stdout) {
    out += new TextDecoder().decode(piece)
    if (out.includes('\n')) break
  }
  return { port: Number(out.replace('PORT ', '')), stop: () => node.kill() }
}

const HOSTS: [string, (options: ServeOptions) => Promise<Host>][] = [
  ['bun', (options) => serveBun(app, options)],
  ['node:http on Bun', (options) => serveNode(app, options)],
]
if (Bun.which('node')) HOSTS.push(['node', realNode])

/** Writes `size` bytes, no faster than the server takes them; stops when the connection does. */
async function fill(socket: Socket, size: number, chunked: boolean): Promise<void> {
  const piece = Buffer.alloc(64 * 1024, 'x')
  for (let left = size; left > 0 && !socket.destroyed; left -= piece.length) {
    const part = piece.subarray(0, Math.min(left, piece.length))
    if (chunked) socket.write(`${part.length.toString(16)}\r\n`)
    const room = socket.write(part)
    if (chunked) socket.write('\r\n')
    if (!room) await until(() => !socket.writableNeedDrain || socket.destroyed)
  }
  if (chunked) socket.write('0\r\n\r\n')
}

/** Waits until `ready`, `ms` at the most. */
async function until(ready: () => boolean | Promise<boolean>, ms = 3000): Promise<boolean> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await ready()) return true
    await Bun.sleep(1)
  }
  return false
}

/** Uploads `size` bytes to `path`, then asks for `/second` on the same connection, as a proxy does. */
async function twice(port: number, path: string, size: number, chunked = false) {
  const socket = connect(port, '127.0.0.1')
  let got = ''
  let error: string | undefined
  socket.on('data', (d) => {
    got += d
  })
  socket.on('error', (e) => {
    error = e.message
  })
  const length = chunked ? 'Transfer-Encoding: chunked' : `Content-Length: ${size}`
  socket.write(`POST ${path} HTTP/1.1\r\nHost: a\r\n${length}\r\n\r\n`)
  await fill(socket, size, chunked)
  const answers = () => got.split('HTTP/1.1 ').length - 1
  await until(() => answers() > 0 || socket.destroyed)
  const asked = Date.now()
  socket.write('GET /second HTTP/1.1\r\nHost: a\r\n\r\n')
  const second = await until(() => got.includes('second') || socket.destroyed)
  socket.destroy()
  return {
    status: Number(got.slice(9, 12)),
    second: second && got.includes('second'),
    ms: Date.now() - asked,
    error,
  }
}

const PING = 0x9
const PONG = 0xa
const TEXT = 0x1

/** A client's WebSocket frame, masked with zeros. */
function frame(opcode: number, payload: string): Buffer {
  const body = Buffer.from(payload)
  if (body.length > 125) throw new Error('frame() writes short frames')
  return Buffer.concat([Buffer.from([0x80 | opcode, 0x80 | body.length, 0, 0, 0, 0]), body])
}

/** The end of a request that asks for a WebSocket, without the key it needs. */
const UPGRADE = 'Connection: Upgrade\r\nUpgrade: websocket\r\n\r\n'

/** A WebSocket on a bare socket, which reads only when it is told to. */
async function bareWebSocket(port: number, path: string, headers = '') {
  const socket = connect(port, '127.0.0.1')
  const key = Buffer.alloc(16, 1).toString('base64')
  socket.write(
    `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${key}\r\n${headers}\r\n`,
  )
  let got = Buffer.alloc(0)
  const frames: { opcode: number; payload: string }[] = []
  let open = false
  let closed: string | undefined
  socket.on('error', (e) => {
    closed = e.message
  })
  socket.on('close', () => {
    closed ??= 'cleanly'
  })
  socket.on('data', (d) => {
    got = Buffer.concat([got, d as Buffer])
    if (!open) {
      const end = got.indexOf('\r\n\r\n')
      if (end < 0) return
      open = true
      got = got.subarray(end + 4)
    }
    let at = 0
    for (;;) {
      const short = got[at + 1] ?? 0
      const start = at + (short === 126 ? 4 : 2)
      const size = short === 126 && got.length >= at + 4 ? got.readUInt16BE(at + 2) : short
      if (got.length < at + 2 || got.length < start + size) break
      frames.push({
        opcode: (got[at] ?? 0) & 0xf,
        payload: got.toString('latin1', start, start + size),
      })
      at = start + size
    }
    got = got.subarray(at)
  })
  await until(() => open)
  return { socket, frames, closed: () => closed }
}

for (const [name, start] of HOSTS)
  describe(`host: ${name}`, () => {
    let host: Host
    beforeAll(async () => {
      host = await start(OPTS)
    })
    afterAll(() => void host.stop())

    /** The line the app logged for `id`. */
    const logged = async (id: string): Promise<string | undefined> => {
      let line: string | undefined
      await until(async () => {
        const res = await fetch(`http://127.0.0.1:${host.port}/log`)
        const lines: unknown = await res.json()
        line = Array.isArray(lines) ? lines.find((l) => l.startsWith(`${id}: `)) : undefined
        return line !== undefined
      })
      return line?.slice(id.length + 2)
    }

    describe('a request whose body the app does not take leaves the connection to the next one', () => {
      for (const [what, path, chunked] of [
        ['refused', '/unread?status=401', false],
        ['refused, of unknown length', '/unread?status=401', true],
        ['answered', '/unread', false],
        ['refused after its first piece', '/peek?status=415', false],
        ['refused after its first piece, of unknown length', '/peek?status=415', true],
        ['answered, of unknown length', '/unread', true],
        ['cancelled after its first piece', '/cancel', false],
      ] as const)
        test(what, async () => {
          const { ms, ...seen } = await twice(host.port, path, 1_000_000, chunked)
          const status = Number(/\d+$/.exec(path)?.[0] ?? 200)
          expect(seen).toEqual({ status, second: true, error: undefined })
          expect(ms).toBeLessThan(500)
        })
      test('answered after its first piece: when the app has stopped reading', async () => {
        const { ms, ...seen } = await twice(host.port, '/peek', 1_000_000)
        expect(seen).toEqual({ status: 200, second: true, error: undefined })
        expect(ms).toBeLessThan(2000)
      })
    })

    test('an upload the client breaks off never looks whole: the read fails with the abort', async () => {
      const id = crypto.randomUUID()
      const socket = connect(host.port, '127.0.0.1')
      socket.write(`POST /read?id=${id} HTTP/1.1\r\nHost: a\r\nContent-Length: 100000\r\n\r\n`)
      await fill(socket, 50_000, false)
      await Bun.sleep(50)
      socket.destroy()
      // Bun gives an error of its own with the abort.
      const why = name === 'bun' ? 'AbortError: The connection was closed.' : "the signal's reason"
      expect(await logged(id)).toBe(`${why}, aborted: true`)
    })

    const channel = () => {
      const room = crypto.randomUUID()
      return { room, path: `/_fyrqo/ch/box?room=${room}` }
    }

    test('a WebSocket that does not read has one pong waiting, for its newest ping', async () => {
      const ws = await bareWebSocket(host.port, channel().path)
      ws.socket.pause()
      const pings = 100_000
      for (let i = 0; i < pings; ) {
        const batch: Buffer[] = []
        for (const end = i + 1000; i < end; ) batch.push(frame(PING, `${++i}`.padStart(125)))
        if (!ws.socket.write(Buffer.concat(batch)))
          await until(() => !ws.socket.writableNeedDrain, 20_000)
      }
      ws.socket.write(frame(TEXT, '{"t":"rpc","id":7,"m":"echo","d":"still here"}'))
      // The server has taken everything before the client reads its first pong.
      await Bun.sleep(300)
      ws.socket.resume()
      const answered = () => ws.frames.some((f) => f.payload.includes('still here'))
      expect(await until(() => answered() || ws.closed() !== undefined)).toBe(true)
      ws.socket.destroy()
      // Bun answers pings itself, within a limit of its own; the message then finds the client too far behind.
      if (name === 'bun') return
      expect(answered()).toBe(true)
      const pongs = ws.frames.filter((f) => f.opcode === PONG)
      expect(pongs.length).toBeLessThan(pings / 2)
      expect(Number(pongs.at(-1)?.payload)).toBe(pings)
    })

    test('a WebSocket is told why it is closed, whatever it still sends', async () => {
      const ws = await bareWebSocket(host.port, channel().path)
      // A frame without a mask ends the connection.
      ws.socket.write(Buffer.from([0x81, 0x01, 0x61]))
      ws.socket.write(Buffer.alloc(3_000_000))
      expect(await until(() => ws.closed() !== undefined)).toBe(true)
      if (name === 'bun') return
      expect(ws.frames.at(-1)).toEqual({ opcode: 8, payload: '\x03\xea' })
      expect(ws.closed()).toBe('cleanly')
    })

    test('a client that ends its side of a WebSocket has left', async () => {
      const { room, path } = channel()
      const ws = await bareWebSocket(host.port, path)
      ws.socket.end()
      expect(await logged(room)).toBe('left')
    })

    test('a WebSocket opens behind a proxy that has the TLS connection', async () => {
      const running = await start({ ...OPTS, trustProxy: true })
      try {
        const proxy = 'X-Forwarded-Proto: https\r\nX-Forwarded-For: 203.0.113.7\r\n'
        const ws = await bareWebSocket(running.port, channel().path, proxy)
        await until(() => ws.frames.length > 0 || ws.closed() !== undefined)
        expect(ws.frames[0]?.payload).toContain('"t":"hello"')
        ws.socket.destroy()
      } finally {
        running.stop()
      }
    })

    for (const [when, sent, proxyProtocol] of [
      ['as they ask for a WebSocket', `GET / HTTP/1.1\r\nHost: a\r\n${UPGRADE}`, false],
      ['before their PROXY line', '', true],
    ] as const)
      test(`clients that reset their connection ${when} harm nobody else`, async () => {
        const running = await start({ ...OPTS, proxyProtocol })
        try {
          for (let i = 0; i < 20; i++) {
            const socket = dial(running.port).on('error', () => {})
            await new Promise<void>((resolve) => socket.once('connect', resolve))
            if (sent) await new Promise((resolve) => socket.write(sent, resolve))
            socket.resetAndDestroy()
          }
          const line = proxyProtocol ? 'PROXY TCP4 203.0.113.7 127.0.0.1 1234 80\r\n' : ''
          const ask = `${line}GET /second HTTP/1.1\r\nHost: a\r\n\r\n`
          expect((await talk(dial(running.port), [ask], 'second')).got).toContain('second')
        } finally {
          running.stop()
        }
      })

    test('a message may be as large as its channel allows; the sender hears of a larger one', async () => {
      const box = connectChannel<never>('box', {
        baseUrl: `http://127.0.0.1:${host.port}`,
        transport: 'websocket',
      })
      const errors: number[] = []
      box.onError(({ status }) => errors.push(status))
      try {
        const large = 'x'.repeat(90_000)
        expect(await box.call('echo', large)).toBe(large)
        box.call('echo', 'x'.repeat(110_000)).catch(() => {})
        await until(() => errors.length > 0)
        expect(errors).toEqual([413])
        expect(await box.call('echo', 'still here')).toBe('still here')
      } finally {
        box.close()
      }
    })

    test('an offer of another protocol is left aside: the request and the next ones are answered', async () => {
      const { got } = await talk(dial(host.port), OFFERS, 'done 1234')
      expect(statuses(got)).toEqual(OFFERS.map(() => '200'))
      // HTTP/1.0 knows no upgrades, and no more than one request on a connection.
      const old = await talk(dial(host.port), [OFFERS[0].replace('HTTP/1.1', 'HTTP/1.0')])
      expect(old.got).toEndWith('second')
      expect(old.closedAfter).toBeLessThan(5)
    })

    const emit = (e: string, d: unknown = null) => JSON.stringify({ t: 'emit', e, d })
    const rpc = (id: number, m: string, d: unknown = null) => JSON.stringify({ t: 'rpc', id, m, d })
    const part = 'x'.repeat(60_000)

    test('a WebSocket that sends more than its handler takes is closed (1008), and `leave` runs', async () => {
      const { room, path } = channel()
      const ws = new WebSocket(`ws://127.0.0.1:${host.port}${path}`)
      const closed = new Promise<CloseEvent>((resolve) => {
        ws.onclose = resolve
      })
      await new Promise((resolve) => {
        ws.onopen = resolve
      })
      ws.send(emit('held'))
      for (let i = 0; i < 175; i++) ws.send(emit('echo', part))
      const { code, reason } = await closed
      expect({ code, reason }).toEqual({ code: 1008, reason: 'Too many messages waiting' })
      // `leave` runs once the handler that works has ended.
      await fetch(`http://127.0.0.1:${host.port}/go?room=${room}`)
      expect(await logged(room)).toBe('left')
    })

    test('the limit of a body may be no whole number, for WebSockets too', async () => {
      const running = await start({ ...OPTS, limits: { bodyBytes: 0.1 * 1024 * 1024 } })
      try {
        const ws = new WebSocket(`ws://127.0.0.1:${running.port}${channel().path}`)
        const got: string[] = []
        ws.onmessage = ({ data }) => got.push(JSON.parse(data).t)
        await new Promise((resolve) => {
          ws.onopen = resolve
        })
        // Its length needs the longest of the three forms that a frame has for it.
        ws.send(rpc(1, 'echo', 'x'.repeat(70_000)))
        expect(await until(() => got.includes('rpc'))).toBe(true)
        ws.close()
      } finally {
        running.stop()
      }
    })

    test('messages wait for a slow handler, and keep their order', async () => {
      const ws = new WebSocket(`ws://127.0.0.1:${host.port}${channel().path}`)
      const got: number[] = []
      ws.onmessage = ({ data }) => {
        const f = JSON.parse(data)
        if (f.t === 'rpc') got.push(f.d)
      }
      await new Promise((resolve) => {
        ws.onopen = resolve
      })
      for (let i = 0; i < 1000; i++) ws.send(rpc(i, i % 250 ? 'echo' : 'slow', i))
      await until(() => got.length === 1000)
      expect(got).toEqual(Array.from({ length: 1000 }, (_, i) => i))
      ws.close()
    })

    test('an SSE client that sends more than its handler takes gets 429s', async () => {
      const { room, path } = channel()
      const url = `http://127.0.0.1:${host.port}${path}`
      const stream = await fetch(url)
      const reader = stream.body?.getReader()
      const hello = new TextDecoder().decode((await reader?.read())?.value)
      const { id, token } = JSON.parse(hello.replace('data: ', ''))
      const post = async (body: string) =>
        (
          await fetch(`${url}&sid=${id}`, {
            method: 'POST',
            headers: { [CHANNEL_TOKEN_HEADER]: token },
            body,
          })
        ).status
      expect(await post(emit('held'))).toBe(204)
      const statuses: number[] = []
      for (let i = 0; i < 175; i++) statuses.push(await post(emit('echo', part)))
      // `realtime.maxQueuedBytes`, 1 MiB.
      expect(statuses.indexOf(429)).toBe(17)
      expect(new Set(statuses.slice(17))).toEqual(new Set([429]))
      // Several messages in one body are taken together or not at all.
      expect(await post(Array(20).fill(emit('echo', part)).join('\n'))).toBe(429)
      await reader?.cancel()
      // What the server has taken is handled first.
      await fetch(`http://127.0.0.1:${host.port}/go?room=${room}`)
      expect(await logged(room)).toBe('left')
    })

    // `Bun.serve` lets go of the body with the answer, read or not.
    if (name === 'bun') return

    test('work that has begun to read the body reads on after the answer', async () => {
      const id = crypto.randomUUID()
      const { ms: _, ...seen } = await twice(host.port, `/behind?id=${id}`, 1_000_000)
      expect(seen).toEqual({ status: 200, second: true, error: undefined })
      const [first, more] = (await logged(id))?.split(' + ') ?? []
      expect(Number(first) + Number.parseInt(more ?? '', 10)).toBe(1_000_000)
    })
    test('work that reads on after the answer sees that the client broke the upload off', async () => {
      const id = crypto.randomUUID()
      const socket = connect(host.port, '127.0.0.1')
      socket.write(`POST /behind?id=${id} HTTP/1.1\r\nHost: a\r\nContent-Length: 9\r\n\r\nhalf`)
      await Bun.sleep(200)
      socket.destroy()
      expect(await logged(id)).toContain('aborted')
    })
    for (const size of [5, 1_000_000])
      test(`work that begins to read after the answer is told so (${size} bytes)`, async () => {
        const id = crypto.randomUUID()
        await twice(host.port, `/late?id=${id}`, size)
        expect(await logged(id)).toStartWith("The request's body was dropped after the answer")
      })
    for (const chunked of [false, true])
      test(`a body over the limit${chunked ? ', of unknown length' : ''}: the client gets the 413, not a reset, and the end of the connection`, async () => {
        const socket = connect(host.port, '127.0.0.1')
        let got = ''
        let error: string | undefined
        const ended = new Promise((resolve) => socket.once('end', resolve))
        socket.on('error', (e) => {
          error = e.message
        })
        const length = chunked ? 'Transfer-Encoding: chunked' : 'Content-Length: 30000000'
        socket.write(`POST /read HTTP/1.1\r\nHost: a\r\n${length}\r\n\r\n`)
        // It reads nothing before it has sent everything.
        await fill(socket, 30_000_000, chunked)
        socket.on('data', (d) => {
          got += d
        })
        await ended
        expect(got).toStartWith('HTTP/1.1 413 ')
        expect(got.toLowerCase()).toContain('\r\nconnection: close\r\n')
        expect(error).toBeUndefined()
      })
    if (openssl.exitCode === 0)
      test('HTTP/2: what the app leaves of a body ends with its answer, and other requests go on', async () => {
        const secure = await start({ ...OPTS, tls: { cert, key, reload: 0 } })
        const open = () =>
          connectHttp2(`https://localhost:${secure.port}`, { ca: readFileSync(cert) })
        const session = open()
        /** Uploads on a stream of its own: the answer's status, and how the stream ended. */
        const upload = async (path: string, size: number) => {
          const stream = session.request({ ':path': path, ':method': 'POST' })
          let status = 0
          stream.on('response', (headers) => {
            status = Number(headers[':status'])
          })
          stream.resume()
          stream.end(Buffer.alloc(size))
          await new Promise((resolve) => stream.once('close', resolve))
          return { status, code: stream.rstCode }
        }
        try {
          for (const [path, status] of [
            ['/unread?status=401', 401],
            ['/unread', 200],
            ['/peek?status=415', 415],
            ['/peek', 200],
            ['/cancel', 200],
          ] as const)
            for (const size of [4, 1_000_000])
              expect(await upload(path, size), `${path}, ${size} bytes`).toEqual({
                status,
                code: 0,
              })
          const read = session.request({ ':path': '/read', ':method': 'POST' })
          read.end(Buffer.alloc(1_000_000))
          expect(await text(read)).toBe('1000000')
          const head = session.request({ ':path': '/', ':method': 'HEAD' })
          const answered = new Promise((resolve) =>
            head.once('response', (headers) => resolve(headers[':status'])),
          )
          expect(await Promise.race([answered, Bun.sleep(2000)])).toBe(200)
          // Node's own client goes on with an upload until the server ends it, whatever the answer was.
          if (name === 'node') {
            const env = { ...process.env, NODE_EXTRA_CA_CERTS: cert }
            const client = Bun.spawn(['node', '-e', NODE_CLIENT, `${secure.port}`], { env })
            expect(await new Response(client.stdout).text()).toBe('401 401 415 200 1000000')
          }
          // A client that leaves in the middle of its upload, before and after it has the answer.
          for (const [path, why] of [
            ['/read', "the signal's reason, aborted: true"],
            ['/behind', 'aborted'],
          ] as const) {
            const id = crypto.randomUUID()
            const leaving = open()
            leaving.request({ ':path': `${path}?id=${id}`, ':method': 'POST' }).write('half')
            await Bun.sleep(200)
            leaving.destroy()
            let line: string | undefined
            await until(async () => {
              const log = await text(session.request({ ':path': '/log' }))
              line = log.split('"').find((l) => l.startsWith(id))
              return line !== undefined
            })
            expect(line).toContain(why)
          }
          // One that asked without a body, and closes its request or the whole connection.
          for (const all of [false, true]) {
            const id = crypto.randomUUID()
            const leaving = open()
            const asked = leaving.request({ ':path': `/work?ms=60000&id=${id}` })
            asked.on('error', () => {})
            await Bun.sleep(200)
            if (all) leaving.destroy()
            else asked.close(constants.NGHTTP2_CANCEL)
            const left = async () => (await text(session.request({ ':path': '/log' }))).includes(id)
            expect(await until(left)).toBe(true)
            leaving.destroy()
          }
          // gRPC looks for the status of a failed call in headers that end the answer.
          const empty = session.request({ ':path': '/unread?status=401', ':method': 'POST' })
          const ends = new Promise<boolean>((resolve) => {
            empty.on('response', (_, flags) => {
              resolve((flags & constants.NGHTTP2_FLAG_END_STREAM) !== 0)
            })
          })
          empty.end('half')
          expect(await ends).toBe(true)
        } finally {
          session.close()
          secure.stop()
        }
      })
    if (openssl.exitCode === 0)
      test('HTTP/2: a client that takes no answer cannot upload for ever', async () => {
        const secure = await start({ ...OPTS, tls: { cert, key, reload: 0 } })
        const session = connectHttp2(`https://localhost:${secure.port}`, {
          ca: readFileSync(cert),
          settings: { initialWindowSize: 0 },
        })
        try {
          for (const path of ['/unread?status=401', '/read']) {
            const stream = session.request({ ':path': path, ':method': 'POST' })
            stream.on('error', () => {})
            let sent = 0
            const [most, piece] = [100, Buffer.alloc(1 << 20)]
            while (sent < most && !stream.closed) {
              sent++
              if (!stream.write(piece))
                await until(() => !stream.writableNeedDrain || stream.closed)
            }
            // The app reads up to the limit, then the server as much for nothing. The rest is on its way.
            expect(sent, path).toBeLessThan(50)
          }
        } finally {
          session.destroy()
          secure.stop()
        }
      }, 20_000)
  })

const OFFER =
  'Connection: Upgrade, HTTP2-Settings\r\nUpgrade: h2c\r\nHTTP2-Settings: AAMAAABkAAQAAP__\r\n'
/** Requests that offer to go on in another protocol, with a body and without, and one that does not. */
const OFFERS = [
  `GET /second HTTP/1.1\r\nHost: a\r\n${OFFER}\r\n`,
  `POST /read HTTP/1.1\r\nHost: a\r\n${OFFER}Content-Length: 5\r\n\r\n12345`,
  `POST /read HTTP/1.1\r\nHost: a\r\n${OFFER}Transfer-Encoding: chunked\r\n\r\n5\r\n12345\r\n0\r\n\r\n`,
  'POST /work?read=text HTTP/1.1\r\nHost: a\r\nContent-Length: 4\r\n\r\n1234',
] as const
/** Uploads to the port it is given on one HTTP/2 connection of Node's, and prints each answer once its stream ends. */
const NODE_CLIENT = `
const session = require('node:http2').connect('https://localhost:' + process.argv[1])
const upload = (path, size) => new Promise((resolve) => {
  let answer = ''
  const stream = session.request({ ':path': path, ':method': 'POST' })
  stream.on('response', (headers) => { if (path !== '/read') answer = headers[':status'] })
  stream.on('data', (data) => { answer += data }).on('close', () => resolve(answer))
  stream.end(Buffer.alloc(size))
  setTimeout(() => resolve(answer + ' and still open'), 2000)
})
void (async () => {
  const answers = [await upload('/unread?status=401', 4)]
  for (const path of ['/unread?status=401', '/peek?status=415', '/peek', '/read']) answers.push(await upload(path, 1000000))
  process.stdout.write(answers.join(' '))
  process.exit()
})()`

/** A connection to `port`, over TLS or not. */
const dial = (port: number, tls = false): Socket =>
  tls ? connectTls({ port, host: 'localhost', ca: readFileSync(cert) }) : connect(port, '127.0.0.1')

const statuses = (got: string) => [...got.matchAll(/HTTP\/1\.1 (\d+)/g)].map(([, status]) => status)

/**
 * Sends `requests` on one connection, each after the answer to the one before. Waits for `last` in the answers, or for
 * the end of the connection without it.
 */
async function talk(socket: Socket, requests: readonly string[], last?: string) {
  let got = ''
  let closed = 0
  socket.on('data', (d) => {
    got += d
  })
  socket.on('error', () => {})
  socket.on('close', () => {
    closed = Date.now()
  })
  let sent = Date.now()
  for (const [i, request] of requests.entries()) {
    await until(() => got.split('HTTP/1.1 ').length > i || closed > 0)
    socket.write(request)
    sent = Date.now()
  }
  await until(() => closed > 0 || (last !== undefined && got.includes(last)), 25_000)
  socket.destroy()
  return { got, closedAfter: closed === 0 ? undefined : (closed - sent) / 1000 }
}

/** Reads what `from` gives of `/large`, a megabyte at a time with a pause of `pauses` ms before each: how much came. */
async function readSlowly(from: Readable, pauses: (read: number) => number): Promise<number> {
  let read = 0
  let next = 0
  let over = false
  from.on('error', () => {})
  from.on('close', () => {
    over = true
  })
  from.on('data', (d: Buffer) => {
    read += d.length
    if (read < next) return
    next = read + 1_000_000
    from.pause()
    setTimeout(() => from.resume(), pauses(read))
  })
  await until(() => over || read >= LARGE, 40_000)
  from.destroy()
  return read
}

/** A client in Node: asks for `/large`, of which it takes nothing, and for another path on the same connection. */
const TAKES_NOTHING = `
const [port, ca, path] = process.argv.slice(1)
const { connect } = require('node:http2')
const session = connect('https://localhost:' + port, { ca: require('node:fs').readFileSync(ca) })
const large = session.request({ ':path': '/large' }).on('error', () => {})
const closed = new Promise((resolve) => large.on('close', resolve))
const other = require('node:stream/consumers').text(session.request({ ':path': path }))
const late = new Promise((resolve) => setTimeout(resolve, 10_000))
Promise.all([other, Promise.race([closed, late])]).then(([other]) => {
  console.log(JSON.stringify({ code: large.rstCode, other }))
  process.exit()
})`

/** The same for one HTTP/2 connection, with one request or none. */
async function talkHttp2(port: number, request?: { path: string; half?: string }, last?: string) {
  const session = connectHttp2(`https://localhost:${port}`, { ca: readFileSync(cert) })
  let got = ''
  let closed = 0
  const sent = Date.now()
  session.on('close', () => {
    closed = Date.now()
  })
  if (request) {
    const stream = session.request({ ':path': request.path, ':method': 'POST' })
    stream.on('error', () => {})
    stream.on('data', (d) => {
      got += d
    })
    if (request.half) stream.write(request.half)
    else stream.end('1234')
  }
  await until(() => closed > 0 || (last !== undefined && got.includes(last)), 25_000)
  session.destroy()
  return { got, closedAfter: closed === 0 ? undefined : (closed - sent) / 1000 }
}

describe.concurrent('the time limits of a connection', () => {
  const limits = { keepAliveTimeout: 1, headersTimeout: 1000, requestTimeout: 1000 }
  const get = (path: string, method = 'GET') => `${method} ${path} HTTP/1.1\r\nHost: a\r\n\r\n`
  /** With a body of `size` bytes, a number: it is text, JSON and a form at once. */
  const post = (path: string, body = '1234', size = body.length) =>
    `POST ${path} HTTP/1.1\r\nHost: a\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: ${size}\r\n\r\n${body}`
  const half = (path: string) => post(path, '12', 4)

  for (const [name, start] of HOSTS) {
    let host: Host
    let secure: Host | undefined
    beforeAll(async () => {
      host = await start({ ...OPTS, limits, ...(name === 'bun' ? { static: { dir: files } } : {}) })
      if (openssl.exitCode !== 0) return
      const tls = { cert, key, ...(name === 'bun' ? { http3: true } : { reload: 0 }) }
      secure = await start({ ...OPTS, limits, tls })
    })
    afterAll(() => {
      host.stop()
      secure?.stop()
    })

    // Bun counts in steps of 4 seconds: 5 at the soonest, 12 after a stream. The time a limit takes there at the most,
    // and one that every limit would have cut.
    const [soon, long] = name === 'bun' ? [19, 10_000] : [6, 3000]
    const work = `/work?ms=${long}`

    test(`${name}: a stream may be silent`, async () => {
      const { got } = await talk(dial(host.port), [get(`/stream?ms=${2 * long}`)], 'last')
      expect(got).toContain('last')
    }, 30_000)

    for (const [when, ...requests] of [
      ['before its first request'],
      ['after a stream', get('/stream?ms=10')],
      ['after an answer', get('/second')],
      ['after an answer to a POST', post('/unread')],
      ['in the middle of the next headers', get('/second'), 'GET /second HTTP/1.1\r\nHo'],
      ['in the middle of a body', half('/read')],
      ['in the middle of a body nobody reads', half('/unread?status=401')],
    ] as const)
      test(`${name}: a client that falls silent ${when} is let go`, async () => {
        expect((await talk(dial(host.port), requests)).closedAfter).toBeLessThan(soon)
      }, 30_000)

    test(`${name}: a client that takes nothing of a large answer is let go, a slow one is not`, async () => {
      const ask = () => {
        const socket = dial(host.port)
        // Bun can't tell a client that takes nothing from a stream with nothing to send: it has a limit for files.
        socket.write(get(name === 'bun' ? '/large.bin' : '/large'))
        return socket
      }
      const [none, slow] = await Promise.all([
        // Bun may count the limit of a file twice.
        readSlowly(ask(), (read) => (read < 1_000_000 ? soon * 1400 : 0)),
        readSlowly(ask(), () => long / 25),
      ])
      // Bun 1.4 would end slow downloads too.
      expect(none < LARGE).toBe(name !== 'bun' || Bun.semver.satisfies(Bun.version, '>=1.5.0'))
      expect(slow).toBeGreaterThanOrEqual(LARGE)
    }, 50_000)

    for (const [what, request] of [
      ['GET', get(work)],
      ['DELETE without a body', get(work, 'DELETE')],
      ['POST', post(work)],
    ] as const)
      test(`${name}: a handler takes the time it needs (${what})`, async () => {
        expect((await talk(dial(host.port), [request], 'done')).got).toContain('done')
      }, 30_000)

    // More than the server reads before the app asks for it. On Node the whole request has `requestTimeout`.
    if (name === 'bun')
      test('bun: a handler takes the time it needs before it reads a large body', async () => {
        const upload = post(`${work}&late`, '1'.repeat(2_000_000))
        expect((await talk(dial(host.port), [upload], 'done')).got).toContain('done 2000000')
      }, 30_000)

    if (openssl.exitCode !== 0) continue
    const port = () => secure?.port ?? 0
    for (const [when, request] of [
      ['before its first request', undefined],
      ['after an answer', { path: '/unread' }],
      ['in the middle of a body', { path: '/read', half: '12' }],
      ['in the middle of a body nobody reads', { path: '/unread?status=401', half: '12' }],
    ] as const)
      test(`${name}, HTTP/2: a client that falls silent ${when} is let go`, async () => {
        expect((await talkHttp2(port(), request)).closedAfter).toBeLessThan(soon)
      }, 30_000)

    test(`${name}, HTTP/2: a handler takes the time it needs`, async () => {
      const { got } = await talkHttp2(port(), { path: `${work}&read=text` }, 'done')
      expect(got).toBe('done 1234')
    }, 30_000)

    if (name === 'node')
      test('node, HTTP/2: an answer that the client takes nothing of ends, and another goes on', async () => {
        const client = Bun.spawn(['node', '-e', TAKES_NOTHING, `${port()}`, cert, work])
        expect(await new Response(client.stdout).json()).toEqual({
          code: constants.NGHTTP2_CANCEL,
          other: 'done 0',
        })
      }, 50_000)

    // Bun 1.4 has no limits for HTTP/1.1 on the server of its `node:http2`.
    if (name === 'node:http on Bun') continue
    for (const [when, ...requests] of [
      ['before its first request'],
      ['after an answer', get('/second')],
      ['in the middle of a body nobody reads', half('/unread?status=401')],
    ] as const)
      test(`${name}, HTTPS: a client that falls silent ${when} is let go`, async () => {
        expect((await talk(dial(port(), true), requests)).closedAfter).toBeLessThan(soon)
      }, 30_000)

    test(`${name}, HTTPS: an offer of another protocol is left aside`, async () => {
      const { got } = await talk(dial(port(), true), OFFERS, 'done 1234')
      expect(statuses(got)).toEqual(OFFERS.map(() => '200'))
    }, 30_000)

    // Bun has the request's own methods time the body over TLS, so each is tried.
    const ways = name === 'bun' ? Object.keys(WAYS) : ['text']
    test(`${name}, HTTPS: the client has a limit for its body, the handler has none`, async () => {
      const seen = ways.map(async (way) => {
        const path = `${work}&read=${way}`
        const [stopped, sent] = await Promise.all([
          talk(dial(port(), true), [half(path)]),
          talk(dial(port(), true), [post(path)], 'done'),
        ])
        expect(stopped.closedAfter, way).toBeLessThan(soon)
        expect(sent.got, way).toContain('done 1234')
      })
      await Promise.all(seen)
    }, 30_000)
  }

  test('bun: a CPU profile over the admin listener takes the time it needs', async () => {
    const env = { FYRQO_PROFILE_TOKEN: 's3cret' }
    const running = await serveBun(app, { ...OPTS, limits, admin: { port: 0 }, profile: true, env })
    try {
      const headers = { authorization: 'Bearer s3cret' }
      const url = new URL('/_fyrqo/profile?cpu=10', running.admin)
      expect((await fetch(url, { headers })).status).toBe(200)
    } finally {
      await running.stop()
    }
  }, 30_000)
})
