/**
 * `server.limits.connections` (RFC 0045) over real sockets, on Node: which connection makes room for a new one, and what
 * a new one gets when none does. `crates/fyrqo-server/tests/connection_limit.rs` has the same cases.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { type ClientHttp2Session, connect as connectHttp2 } from 'node:http2'
import { connect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CONNECTION_FIRST } from '#config/defaults-hosts'
import { Connections, type Ends, type Held } from '../../src/serve/hosts/connections.ts'
import { endProcesses, RUNTIMES, type ServerProcess, serveProcess, until } from './processes.ts'

afterAll(endProcesses)

/** A client's connection. */
interface Client {
  socket: Socket
  /** What it has read. */
  seen(): string
  open(): boolean
}

const clients: Socket[] = []
function dial(port: number): Client {
  const socket = connect(port, '127.0.0.1')
  clients.push(socket)
  let seen = ''
  let open = true
  socket.setEncoding('latin1')
  socket.on('data', (piece) => {
    seen += piece
  })
  socket.on('close', () => {
    open = false
  })
  socket.on('error', () => {})
  return { socket, seen: () => seen, open: () => open }
}
const WEBSOCKET =
  'connection: upgrade\r\nupgrade: websocket\r\nsec-websocket-version: 13\r\nsec-websocket-key: dGhlIHNhbXBsZSBub25jZQ==\r\n'
const request = (path: string, more = ''): string =>
  `GET ${path} HTTP/1.1\r\nhost: x\r\n${more}\r\n`

/** Sends a request, and waits for the end of its answer: `end`. */
async function get(client: Client, path: string, end = 'done', more = ''): Promise<string> {
  const before = client.seen().length
  client.socket.write(request(path, more))
  await until(() => client.seen().slice(before).includes(end) || !client.open(), 5000)
  return client.seen().slice(before)
}

const APP = `async (request, platform) => {
  const { pathname } = new URL(request.url)
  if (pathname === '/held') await sleep(60_000)
  if (pathname === '/upload') await request.arrayBuffer()
  if (pathname === '/stream' || pathname === '/events') {
    const type = pathname === '/events' ? 'text/event-stream' : 'text/plain'
    const body = new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode('begun')) })
    return new Response(body, { headers: { 'content-type': type } })
  }
  if (pathname === '/large') return new Response('x'.repeat(16 << 20))
  if (pathname === '/echo') {
    const { socket, response } = platform.ctx.upgradeWebSocket(request)
    socket.addEventListener('message', (e) => socket.send(e.data))
    return response
  }
  if (pathname === '/socket') return platform.ctx.upgradeWebSocket(request).response
  return new Response('done')
}`

describe('the longest idle one makes room', () => {
  /** Connections in `c`, by a name. */
  function named(c: Connections) {
    const ended: string[] = []
    const ends = (name: string): Ends => ({
      close: () => ended.push(`${name} closed`),
      destroy: () => ended.push(`${name} destroyed`),
    })
    return { ended, open: (name: string): Held => c.open(ends(name)) }
  }

  test('the order is that of the last request, and a busy one is left alone', () => {
    const c = new Connections(3, 64, 0)
    const { ended, open } = named(c)
    const [a, b] = [open('a'), open('b')]
    open('c')
    for (const held of [a, b]) c.begin(held)
    c.end(a)
    open('d')
    expect(ended).toEqual(['c closed'])
    open('e')
    expect(ended).toEqual(['c closed', 'a closed'])
    // Two requests at once, over HTTP/2: idle after both.
    c.begin(b)
    c.end(b)
    open('f')
    expect(ended).toEqual(['c closed', 'a closed', 'd closed'])
  })

  test('above the limit: refused, unless there is room by the time of the request', () => {
    const c = new Connections(1, 64, 0)
    const { ended, open } = named(c)
    const a = open('a')
    expect(c.begin(a)).toBe(true)
    const [b, d] = [open('b'), open('d')]
    expect(c.begin(b)).toBe(false)
    c.end(b)
    c.closed(b)
    c.end(a)
    expect(c.begin(d)).toBe(true)
    expect(ended).toEqual(['a closed'])
    expect(c.begin(open('e'))).toBe(false)
  })

  test('those that are told to go are few: past that the oldest is cut off', () => {
    const c = new Connections(1, 2, 0)
    const { ended, open } = named(c)
    c.begin(open('busy'))
    for (const name of ['a', 'b', 'd', 'e']) open(name)
    expect(ended).toEqual(['a destroyed', 'b destroyed'])
  })

  test('one that finds room for its request is not the one that is cut off for it', () => {
    const c = new Connections(1, 2, 0)
    const { ended, open } = named(c)
    const a = open('a')
    c.begin(a)
    const b = open('b')
    open('d')
    c.end(a)
    expect(c.begin(b)).toBe(true)
    expect(ended).toEqual(['a closed'])
  })

  test('one that has just come has time for its first request', async () => {
    const c = new Connections(2, 64, 50)
    const { ended, open } = named(c)
    open('a')
    const b = open('b')
    expect(c.begin(open('d'))).toBe(false)
    // One that has had an answer has no such time, also when it came later.
    c.begin(b)
    c.end(b)
    expect(c.begin(open('e'))).toBe(true)
    expect(ended).toEqual(['b closed'])
    await Bun.sleep(60)
    open('f')
    expect(ended).toEqual(['b closed', 'a closed'])
  })
})

describe.if(RUNTIMES.includes('node'))('on Node', () => {
  let server: ServerProcess
  beforeAll(async () => {
    server = await serveProcess('node', APP, {
      health: true,
      reserve: 0,
      workers: 1,
      limits: { connections: 2 },
      shutdown: { timeout: 200 },
    })
    await until(async () => (await get(dial(server.port), '/')).includes('done'))
  })
  /** Closes what the last test left open, and waits until the server has seen it. */
  const fresh = async (): Promise<void> => {
    for (const socket of clients.splice(0)) socket.destroy()
    await Bun.sleep(50)
  }

  test('one more closes the connection that was idle for the longest', async () => {
    await fresh()
    const [a, b] = [dial(server.port), dial(server.port)]
    expect(await get(b, '/')).toContain('200 OK')
    // Node says how long it keeps a connection: longer than a proxy, where the limit holds.
    expect(await get(a, '/')).toContain('timeout=75')
    const c = dial(server.port)
    expect(await get(c, '/')).toContain('200 OK')
    expect(await until(() => !b.open(), 2000)).toBe(true)
    expect(a.open()).toBe(true)
    expect(await get(a, '/')).toContain('200 OK')
  })

  test('a connection that has asked for nothing is idle, also half-way through its headers', async () => {
    await fresh()
    const [a, b] = [dial(server.port), dial(server.port)]
    a.socket.write('GET / HTTP/1.1\r\nhost: x\r\n')
    await Bun.sleep(CONNECTION_FIRST + 50)
    const c = dial(server.port)
    expect(await get(c, '/')).toContain('200 OK')
    expect(await until(() => !a.open(), 2000)).toBe(true)
    expect(b.open()).toBe(true)
  })

  const BUSY: [string, string, string][] = [
    ['a stream', '/stream', ''],
    ['an event stream', '/events', ''],
    ['a WebSocket', '/socket', WEBSOCKET],
  ]
  for (const [what, path, headers] of BUSY)
    test(`${what} is busy to its end: a new connection gets a 503 and is closed, a health check its answer`, async () => {
      await fresh()
      const [a, b] = [dial(server.port), dial(server.port)]
      const begun = path === '/socket' ? '101 Switching' : 'begun'
      expect(await get(a, path, begun, headers)).toContain(begun)
      b.socket.write('POST /upload HTTP/1.1\r\nhost: x\r\ncontent-length: 9\r\n\r\nhalf')
      await Bun.sleep(50)
      const refused = dial(server.port)
      const answer = await get(refused, '/', '}')
      expect(answer).toContain('503 Service Unavailable')
      expect(answer.toLowerCase()).toContain('retry-after: 1\r\n')
      expect(answer.toLowerCase()).toContain('connection: close\r\n')
      expect(await until(() => !refused.open(), 2000)).toBe(true)
      for (const check of ['/_fyrqo/health', '/_fyrqo/ready']) {
        const probe = dial(server.port)
        expect(await get(probe, check, '}')).toContain('200 OK')
        expect(await until(() => !probe.open(), 2000)).toBe(true)
      }
      expect([a.open(), b.open()]).toEqual([true, true])
      // The upload ends: its connection is idle, and makes room.
      b.socket.write('other')
      expect(await until(() => b.seen().includes('done'), 2000)).toBe(true)
      expect(await get(dial(server.port), '/')).toContain('200 OK')
    })

  test('an answer is at work until its last byte is out', async () => {
    await fresh()
    const [a, b] = [dial(server.port), dial(server.port)]
    a.socket.write(request('/large', 'connection: close\r\n'))
    a.socket.pause()
    await get(b, '/events', 'begun')
    await Bun.sleep(200)
    for (let i = 0; i < 80; i++) dial(server.port)
    expect(await get(dial(server.port), '/', '}')).toContain('503 Service Unavailable')
    a.socket.resume()
    expect(await until(() => !a.open(), 5000)).toBe(true)
    expect(a.seen().length).toBeGreaterThan(16 << 20)
  })

  test('many who come at once have an answer each: those there is room for, and the others a 503', async () => {
    await fresh()
    const all = await Promise.all(
      Array.from({ length: 20 }, () => get(dial(server.port), '/events', '\r\n\r\n')),
    )
    const answers = all.map((answer) => answer.slice(9, 12)).sort()
    expect(answers).toEqual(['200', '200', ...Array(18).fill('503')])
  })

  test('a flood of new ones leaves the busy ones alone, and few of its own open', async () => {
    await fresh()
    const [a, b] = [dial(server.port), dial(server.port)]
    await Promise.all([get(a, '/events', 'begun'), get(b, '/events', 'begun')])
    const flood = Array.from({ length: 200 }, () => dial(server.port))
    expect(await until(() => flood.filter((c) => c.open()).length <= 64, 5000)).toBe(true)
    expect([a.open(), b.open()]).toEqual([true, true])
    expect(await get(dial(server.port), '/_fyrqo/health', '}')).toContain('200 OK')
  })
})

test.if(RUNTIMES.includes('node'))(
  'limits.requests on Node: a WebSocket that leaves while it waits makes room for the next one',
  async () => {
    const server = await serveProcess('node', APP, {
      reserve: 0,
      workers: 1,
      queue: 1,
      limits: { requests: 1 },
      shutdown: { timeout: 200 },
    })
    expect(await until(async () => (await get(dial(server.port), '/')).includes('200 OK'))).toBe(
      true,
    )
    const upload = dial(server.port)
    upload.socket.write('POST /upload HTTP/1.1\r\nhost: x\r\ncontent-length: 9\r\n\r\nhalf')
    await Bun.sleep(50)
    const leaves = dial(server.port)
    leaves.socket.write(request('/socket', WEBSOCKET))
    await Bun.sleep(50)
    leaves.socket.destroy()
    await Bun.sleep(50)
    const next = get(dial(server.port), '/')
    await Bun.sleep(50)
    upload.socket.write('other')
    expect(await next).toContain('200 OK')
    // One that stays has its turn, and what it says before the answer is not lost.
    const again = dial(server.port)
    again.socket.write('POST /upload HTTP/1.1\r\nhost: x\r\ncontent-length: 9\r\n\r\nhalf')
    await Bun.sleep(50)
    const stays = dial(server.port)
    stays.socket.write(request('/echo', WEBSOCKET))
    await Bun.sleep(50)
    // The text `hi`, with a mask of zeros.
    stays.socket.write(new Uint8Array([0x81, 0x82, 0, 0, 0, 0, 0x68, 0x69]))
    await Bun.sleep(50)
    again.socket.write('other')
    expect(await until(() => stays.seen().endsWith('hi'), 2000)).toBe(true)
    expect(stays.seen()).toContain('101 Switching')
  },
  30_000,
)

describe.if(RUNTIMES.includes('node') && !!Bun.which('openssl'))('over TLS, on Node', () => {
  test('behind a proxy that says who it is for (the PROXY protocol) each is counted once', async () => {
    const server = await serveProcess('node', APP, {
      health: true,
      reserve: 0,
      workers: 1,
      proxyProtocol: true,
      limits: { connections: 1 },
      shutdown: { timeout: 200 },
    })
    const via = (): Client => {
      const client = dial(server.port)
      client.socket.write('PROXY TCP4 203.0.113.7 127.0.0.1 1234 80\r\n')
      return client
    }
    expect(await until(async () => (await get(via(), '/')).includes('200 OK'), 10_000)).toBe(true)
    // One that has not said who it is for is idle too, after the time for a first request.
    const silent = dial(server.port)
    await Bun.sleep(CONNECTION_FIRST + 50)
    const a = via()
    expect(await get(a, '/events', 'begun')).toContain('200 OK')
    expect(await until(() => !silent.open(), 2000)).toBe(true)
    const refused = via()
    expect(await get(refused, '/', '}')).toContain('503 Service Unavailable')
    expect(await until(() => !refused.open(), 2000)).toBe(true)
    expect(await get(via(), '/_fyrqo/health', '}')).toContain('200 OK')
    a.socket.destroy()
    await Bun.sleep(50)
    expect(await get(via(), '/')).toContain('200 OK')
  }, 30_000)

  const work = mkdtempSync(join(tmpdir(), 'fyrqo-limit-'))
  afterAll(() => rmSync(work, { recursive: true, force: true }))

  test('HTTP/2: idle without a stream, and told goodbye; the 503 comes over it too', async () => {
    const [cert, key] = [join(work, 'cert.pem'), join(work, 'key.pem')]
    const made = Bun.spawnSync(
      ['openssl', 'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1']
        .concat(['-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost'])
        .concat(['-addext', 'subjectAltName=DNS:localhost']),
      { stderr: 'ignore' },
    )
    expect(made.exitCode).toBe(0)
    const server = await serveProcess('node', APP, {
      health: true,
      reserve: 0,
      workers: 1,
      limits: { connections: 1 },
      shutdown: { timeout: 200 },
      tls: { cert, key },
    })
    const sessions: ClientHttp2Session[] = []
    const session = (): ClientHttp2Session => {
      const s = connectHttp2(`https://localhost:${server.port}`, { rejectUnauthorized: false })
      s.on('error', () => {})
      sessions.push(s)
      return s
    }
    const status = (s: ClientHttp2Session, path: string): Promise<number> =>
      new Promise((resolve, reject) => {
        const stream = s.request({ ':path': path })
        stream.on('response', (headers) => resolve(Number(headers[':status'])))
        stream.on('error', reject)
        stream.on('close', () => reject(new Error('closed')))
        stream.resume()
      })
    // Until it listens.
    expect(
      await until(async () => {
        const s = session()
        return (await status(s, '/').catch(() => 0)) === 200
      }, 10_000),
    ).toBe(true)
    const a = session()
    expect(await status(a, '/')).toBe(200)
    let goodbye = false
    a.on('goaway', () => {
      goodbye = true
    })
    const b = session()
    expect(await status(b, '/events')).toBe(200)
    expect(await until(() => a.closed && goodbye, 2000)).toBe(true)
    // Its event stream keeps the one place.
    const refused = session()
    expect(await status(refused, '/')).toBe(503)
    expect(await until(() => refused.closed, 2000)).toBe(true)
    expect(await status(session(), '/_fyrqo/health')).toBe(200)
    expect(b.closed).toBe(false)
    for (const s of sessions) s.destroy()
  }, 30_000)
})

test('Bun does not tell of its connections: the server says that the limit does nothing, and serves', async () => {
  const server = await serveProcess('bun', APP, {
    reserve: 0,
    workers: 1,
    limits: { connections: 1 },
    shutdown: { timeout: 200 },
  })
  expect(await until(async () => (await get(dial(server.port), '/')).includes('200 OK'))).toBe(true)
  expect(server.log()).toContain('server.limits.connections does nothing on Bun')
}, 30_000)
