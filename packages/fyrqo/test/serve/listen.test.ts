import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { connect, createServer as createNetServer, type Server as NetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LISTEN_SOCKETS, LISTEN_SOCKETS_NODE } from '#config/defaults-hosts'
import { serveBun } from '../../src/serve/hosts/bun.ts'
import { serveNode } from '../../src/serve/hosts/node.ts'
import {
  type Address,
  addresses,
  addressText,
  certificateNames,
  parseAddress,
} from '../../src/serve/listen.ts'
import { parseProxyHeader } from '../../src/serve/proxy-protocol.ts'
import type { Running } from '../../src/serve/shutdown.ts'
import type { ServeOptions } from '../../src/serve/types.ts'
import { endProcesses, RUNTIMES, serveProcess, until } from './processes.ts'

const fixtures = join(import.meta.dir, '../../../../crates/fyrqo/tests/fixtures')
const fixture = (name: string): unknown => JSON.parse(readFileSync(join(fixtures, name), 'utf8'))
const dir = mkdtempSync(join(tmpdir(), 'fyrqo-listen-'))
afterAll(() => {
  endProcesses()
  rmSync(dir, { recursive: true, force: true })
})

interface ListenFixture {
  parse: { text: string; address: Address | null }[]
  precedence: {
    name: string
    inputs: {
      deployPort?: number
      deployHost?: string
      listen?: string[]
      port?: number
      host?: string
    }
    addresses: string[]
    v6Only: boolean[]
    notes: number
  }[]
  names: { addresses: string[]; names: string[] }[]
}

interface ProxyCase {
  name: string
  text?: string
  hex?: string
  expect:
    | { state: 'incomplete' | 'invalid' }
    | { state: 'done'; length: number; source: [string, number] | null }
}

const bytesOf = (c: ProxyCase): Uint8Array =>
  c.text !== undefined
    ? Uint8Array.from(c.text, (ch) => ch.charCodeAt(0))
    : Uint8Array.from((c.hex ?? '').match(/../g) ?? [], (h) => Number.parseInt(h, 16))

const proxyCases = (fixture('proxy-protocol.json') as { cases: ProxyCase[] }).cases

describe('the shared fixtures', () => {
  const f = fixture('listen-addresses.json') as ListenFixture

  test('addresses read as listen-addresses.json says', () => {
    for (const c of f.parse) {
      if (c.address === null) expect(() => parseAddress(c.text)).toThrow(`"${c.text}"`)
      else expect(parseAddress(c.text)).toEqual(c.address)
    }
  })

  test('--port/--host, then server.listen, then port/host', () => {
    for (const c of f.precedence) {
      const { list, notes } = addresses({ ...c.inputs, defaultPort: 3000, defaultHost: '0.0.0.0' })
      expect([c.name, list.map(addressText)]).toEqual([c.name, c.addresses])
      expect([c.name, list.map((a) => a.kind === 'tcp' && a.v6Only === true)]).toEqual([
        c.name,
        c.v6Only,
      ])
      expect([c.name, notes.length]).toEqual([c.name, c.notes])
    }
  })

  test('the names a self-signed certificate covers', () => {
    for (const c of f.names)
      expect(certificateNames(c.addresses.map(parseAddress))).toEqual(c.names)
  })

  test('PROXY headers read as proxy-protocol.json says', () => {
    for (const c of proxyCases) {
      const got = parseProxyHeader(bytesOf(c))
      if (c.expect.state !== 'done') {
        expect([c.name, got.state]).toEqual([c.name, c.expect.state])
        continue
      }
      const source = c.expect.source
      expect([c.name, got]).toEqual([
        c.name,
        {
          state: 'done',
          length: c.expect.length,
          ...(source ? { source: { address: source[0], port: source[1] } } : {}),
        },
      ])
    }
  })

  test('the PROXY parser takes any bytes', () => {
    const valid = proxyCases.filter((c) => c.expect.state === 'done').map(bytesOf)
    // xorshift, seeded: the same bytes on every run, so a failure can be found again.
    let seed = 0x5eedf00d
    const next = (): number => {
      seed ^= seed << 13
      seed ^= seed >>> 17
      seed ^= seed << 5
      return seed >>> 0
    }
    const random = (n: number): Uint8Array => Uint8Array.from({ length: n }, () => next() & 0xff)
    for (let round = 0; round < 20_000; round++) {
      let bytes: Uint8Array = Uint8Array.from(valid[round % valid.length] ?? [])
      const kind = next() % 4
      if (kind === 0) bytes[next() % bytes.length] = next() & 0xff
      else if (kind === 1) bytes = bytes.subarray(0, next() % (bytes.length + 1))
      else if (kind === 2) bytes = Uint8Array.from([...bytes, ...random(next() % 64)])
      else bytes = random(next() % 300)
      const got = parseProxyHeader(bytes)
      if (got.state === 'done') expect(got.length).toBeLessThanOrEqual(bytes.length)
    }
    // Every prefix of a whole header is incomplete; bytes after it don't change what it says.
    for (const bytes of valid) {
      const whole = parseProxyHeader(bytes)
      if (whole.state !== 'done') throw new Error('not a whole header')
      for (let cut = 0; cut < whole.length; cut++)
        expect(parseProxyHeader(bytes.subarray(0, cut)).state).toBe('incomplete')
      const more = Uint8Array.from([
        ...bytes.subarray(0, whole.length),
        ...new TextEncoder().encode('\x16GET / HTTP/1.1\r\n'),
      ])
      expect(parseProxyHeader(more)).toEqual(whole)
    }
  })
})

/** The app answers with the client address it was given. */
const whoami = async (_r: Request, platform?: unknown): Promise<Response> =>
  new Response(String(Reflect.get(Object(platform), 'clientAddress') ?? 'none'))

/** One raw HTTP/1.1 GET on a socket that first sends `before`: (status, body), or `undefined` when it was closed. */
function rawGet(
  where: { port: number; host: string } | { path: string },
  path = '/',
  before: Uint8Array = new Uint8Array(0),
): Promise<[number, string] | undefined> {
  return new Promise((resolve) => {
    const socket = 'path' in where ? connect(where.path) : connect(where.port, where.host)
    let text = ''
    socket.on('connect', () => {
      socket.write(before)
      socket.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`)
    })
    socket.on('data', (c) => {
      text += c.toString()
    })
    socket.on('error', () => resolve(undefined))
    socket.on('close', () => {
      const status = Number(text.slice(9, 12))
      if (!status) return resolve(undefined)
      const body = text.slice(text.indexOf('\r\n\r\n') + 4)
      // Chunked: the one chunk's text.
      const chunked = /transfer-encoding: chunked/i.test(text)
      resolve([status, chunked ? (body.split('\r\n')[1] ?? '') : body])
    })
  })
}

const tcp = (address: string): { port: number; host: string } => {
  const a = parseAddress(address)
  if (a.kind !== 'tcp') throw new Error(address)
  return { port: a.port, host: a.host }
}

const hasIpv6 = await new Promise<boolean>((resolve) => {
  const s = createNetServer()
  s.once('error', () => resolve(false))
  s.listen(0, '::1', () => s.close(() => resolve(true)))
})
const withIpv6 = hasIpv6 ? test : test.skip

/** A free TCP port on every interface (IPv4). */
const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const s: NetServer = createNetServer()
    s.listen(0, '0.0.0.0', () => {
      const info = s.address()
      const port = info !== null && typeof info === 'object' ? info.port : 0
      s.close(() => resolve(port))
    })
  })

/** The path of a Unix socket whose server was killed. */
function socketLeftBehind(name: string): string {
  const path = join(dir, name)
  const leave = `Bun.listen({ unix: ${JSON.stringify(path)}, socket: { data() {} } }); process.kill(process.pid, 'SIGKILL')`
  Bun.spawnSync([process.execPath, '-e', leave])
  expect(existsSync(path)).toBe(true)
  return path
}

/** How many processes (on Deno, threads) of a `serveProcess` answer at `where`: it waits for `count` of them. */
async function answering(count: number, where: Parameters<typeof rawGet>[0]): Promise<number> {
  const seen = new Set<string>()
  await until(async () => {
    const [status, id] = (await rawGet(where, '/pid')) ?? []
    if (status === 200 && id) seen.add(id)
    return seen.size >= count
  }, 6000)
  return seen.size
}

const quiet = { workers: 1, shutdown: { signals: false as const, timeout: 2000 } }
type Serve = (app: typeof whoami, options: ServeOptions) => Promise<Running>
const hosts: [string, Serve][] = [
  ['node', (app, options) => serveNode(app, options)],
  ['bun', (app, options) => serveBun(app, options)],
]

for (const [host, serve] of hosts) {
  describe(`server.listen on ${host}`, () => {
    withIpv6('IPv4 and IPv6 addresses at once', async () => {
      const running = await serve(whoami, { ...quiet, listen: ['127.0.0.1:0', '[::1]:0'] })
      try {
        const [v4 = '', v6 = ''] = running.addresses ?? []
        expect(v4).toMatch(/^127\.0\.0\.1:\d+$/)
        expect(v6).toMatch(/^\[::1\]:\d+$/)
        expect(await rawGet(tcp(v4))).toEqual([200, '127.0.0.1'])
        expect(await rawGet(tcp(v6))).toEqual([200, '::1'])
      } finally {
        await running.stop()
      }
    })

    withIpv6('IPv4 and IPv6 wildcards on one port', async () => {
      const port = await freePort()
      const running = await serve(whoami, { ...quiet, listen: [`0.0.0.0:${port}`, `[::]:${port}`] })
      try {
        expect((await rawGet({ host: '127.0.0.1', port }))?.[0]).toBe(200)
        expect((await rawGet({ host: '::1', port }))?.[0]).toBe(200)
      } finally {
        await running.stop()
      }
    })

    test('a Unix socket, its file gone when the server stops', async () => {
      const path = join(dir, `${host}.sock`)
      const running = await serve(whoami, { ...quiet, listen: [`unix:${path}`] })
      try {
        expect(running.addresses).toEqual([`unix:${path}`])
        const answer = await rawGet({ path })
        expect(answer?.[0]).toBe(200)
      } finally {
        await running.stop()
      }
      expect(existsSync(path)).toBe(false)
    })

    test('a Unix socket left behind is replaced, and one that a server answers on is taken', async () => {
      const path = socketLeftBehind(`${host}-live.sock`)
      const options = { ...quiet, listen: [`unix:${path}`] }
      const running = await serve(whoami, options)
      try {
        await expect(serve(whoami, options)).rejects.toThrow(`can't listen on unix:${path}`)
        expect((await rawGet({ path }))?.[0]).toBe(200)
      } finally {
        await running.stop()
      }
    })

    test('an address that cannot open stops the start, naming it', async () => {
      const taken = createNetServer()
      await new Promise<void>((resolve) => taken.listen(0, '127.0.0.1', () => resolve()))
      const info = taken.address()
      const port = info !== null && typeof info === 'object' ? info.port : 0
      try {
        await expect(
          serve(whoami, { ...quiet, listen: ['127.0.0.1:0', `127.0.0.1:${port}`] }),
        ).rejects.toThrow(`127.0.0.1:${port}`)
      } finally {
        taken.close()
      }
      await expect(serve(whoami, { ...quiet, listen: ['::1:80'] })).rejects.toThrow('"::1:80"')
    })

    test('the admin listener serves the internal endpoints alone', async () => {
      const running = await serve(whoami, {
        ...quiet,
        listen: ['127.0.0.1:0'],
        admin: { port: 0, host: '127.0.0.1' },
        health: { path: '/healthz', readyPath: '/readyz' },
        metrics: true,
      })
      try {
        const admin = running.admin
        if (!admin) throw new Error('no admin listener')
        const at = { host: '127.0.0.1', port: Number(admin.port) }
        expect((await rawGet(at, '/healthz'))?.[0]).toBe(200)
        expect((await rawGet(at, '/readyz'))?.[0]).toBe(200)
        expect((await rawGet(at, '/_fyrqo/metrics'))?.[0]).toBe(200)
        expect((await rawGet(at, '/'))?.[0]).toBe(404)
        // On the public address the app has every path, the internal ones included.
        const pub = tcp(running.addresses?.[0] ?? '')
        expect(await rawGet(pub, '/healthz')).toEqual([200, '127.0.0.1'])
        expect(await rawGet(pub, '/_fyrqo/metrics')).toEqual([200, '127.0.0.1'])
      } finally {
        await running.stop()
      }
    })

    test('the PROXY protocol names the client, and a connection without it is refused', async () => {
      const running = await serve(whoami, {
        ...quiet,
        listen: ['127.0.0.1:0', `unix:${join(dir, `${host}-proxy.sock`)}`],
        proxyProtocol: true,
        admin: { port: 0, host: '127.0.0.1' },
        health: true,
        limits: { headersTimeout: 500 },
      })
      try {
        const at = tcp(running.addresses?.[0] ?? '')
        for (const c of proxyCases) {
          if (c.expect.state !== 'done') continue
          // The client the header names, or the socket's peer when it names none (LOCAL, UNKNOWN, UNIX).
          const want = c.expect.source?.[0] ?? '127.0.0.1'
          const header = bytesOf(c).subarray(0, c.expect.length)
          expect([c.name, await rawGet(at, '/', header)]).toEqual([c.name, [200, want]])
        }
        // Behind a Unix socket too.
        const v1 = new TextEncoder().encode('PROXY TCP4 192.0.2.9 192.0.2.1 5 6\r\n')
        expect(await rawGet({ path: join(dir, `${host}-proxy.sock`) }, '/', v1)).toEqual([
          200,
          '192.0.2.9',
        ])
        expect(await rawGet(at)).toBeUndefined()
        // The admin listener is not behind the balancer: no header there.
        const admin = { host: '127.0.0.1', port: Number(running.admin?.port) }
        expect((await rawGet(admin, '/_fyrqo/health'))?.[0]).toBe(200)
      } finally {
        await running.stop()
      }
    })
  })
}

// Threads share a port with Deno's `reusePort`, and a Unix socket has one of them. One thread has neither.
describe.if(RUNTIMES.includes('deno'))('server.listen on deno', () => {
  const start = (workers: number, listen: string[]) =>
    serveProcess('deno', "async (_, platform) => new Response(platform.clientAddress ?? 'none')", {
      workers,
      listen,
    })

  for (const workers of [1, 2])
    withIpv6(
      `IPv4 and IPv6 wildcards on one port, with workers: ${workers}`,
      async () => {
        const port = await freePort()
        const server = await start(workers, [`0.0.0.0:${port}`, `[::]:${port}`])
        for (const host of ['127.0.0.1', '::1']) {
          expect(await answering(workers, { host, port })).toBe(workers)
          expect(await rawGet({ host, port })).toEqual([200, host])
        }
        server.signalAll('SIGTERM')
        expect(await server.exited).toBe(0)
      },
      20_000,
    )

  test('a Unix socket beside a port, with workers', async () => {
    const [port, path] = [await freePort(), join(dir, 'deno.sock')]
    const server = await start(2, [`127.0.0.1:${port}`, `unix:${path}`])
    expect(await answering(2, { host: '127.0.0.1', port })).toBe(2)
    expect(await rawGet({ path })).toEqual([200, 'none'])
    expect(server.log()).not.toContain('failed')
    server.signalAll('SIGTERM')
    expect(await server.exited).toBe(0)
  }, 20_000)

  test('nothing but a Unix socket has one thread', async () => {
    const path = join(dir, 'deno-alone.sock')
    const server = await start(2, [`unix:${path}`])
    expect(await answering(1, { path })).toBe(1)
    expect(server.log()).toContain('workers: 2 needs')
    expect(server.log()).not.toContain('failed')
  }, 20_000)
})

/** An app whose worker waits before it removes a file, the second one longer than the first. */
const SLOW_TO_REMOVE = `(() => {
  const [fs, cluster, { syncBuiltinESMExports }] = ['node:fs', 'node:cluster', 'node:module'].map((name) =>
    process.getBuiltinModule(name))
  const remove = fs.unlinkSync
  fs.unlinkSync = (path) => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500 * (cluster.worker?.id ?? 0))
    remove(path)
  }
  syncBuiltinESMExports()
  return async () => new Response('ok')
})()`

test.if(RUNTIMES.includes('node'))(
  'a Unix socket left behind is replaced once, not by each worker',
  async () => {
    const path = socketLeftBehind('node-workers.sock')
    const listen = [`unix:${path}`]
    const server = await serveProcess('node', SLOW_TO_REMOVE, { workers: 2, listen })
    expect(await answering(2, { path })).toBe(2)
    server.signalAll('SIGTERM')
    expect(await server.exited).toBe(0)
    expect(existsSync(path)).toBe(false)
  },
  20_000,
)

test('--port and --host win over server.listen', async () => {
  const running = await serveNode(whoami, { ...quiet, listen: ['127.0.0.1:1', '127.0.0.1:2'] }, [
    '--port',
    '0',
    '--host',
    '127.0.0.1',
  ])
  try {
    expect(running.addresses?.length).toBe(1)
    expect((await rawGet({ host: '127.0.0.1', port: running.port }))?.[0]).toBe(200)
  } finally {
    await running.stop()
  }
})

test.each(RUNTIMES)(
  'a server on %s with workers does not share the port of another one',
  async (runtime) => {
    const app = "async () => new Response('first')"
    const first = await serveProcess(runtime, app, { workers: 2 })
    expect((await first.pids(2)).size).toBe(2)
    const second = await serveProcess(runtime, app, { workers: 2, port: first.port })
    const waited = Bun.sleep(8000).then(() => 'it runs')
    expect(await Promise.race([second.exited, waited])).toBe(1)
    expect(second.log()).toContain(`can't listen on 127.0.0.1:${first.port}`)
  },
  20_000,
)

// An older Node passes the connections on from its supervisor.
const ownSockets =
  process.platform === 'linux' &&
  RUNTIMES.includes('node') &&
  Bun.semver.satisfies(
    Bun.spawnSync(['node', '--version']).stdout.toString().trim().slice(1),
    `>=${LISTEN_SOCKETS_NODE}.0`,
  )

test.if(ownSockets)('each worker on node has sockets of its own for the port', async () => {
  const app = 'async () => new Response(String(process.pid))'
  const server = await serveProcess('node', app, { workers: 3 })
  expect((await server.pids(3)).size).toBe(3)
  const port = server.port.toString(16).toUpperCase().padStart(4, '0')
  // 0A: it listens.
  const listening = new RegExp(`:${port} [0-9A-F]+:0000 0A `, 'g')
  expect([...readFileSync('/proc/net/tcp', 'utf8').matchAll(listening)]).toHaveLength(
    3 * LISTEN_SOCKETS,
  )
})
