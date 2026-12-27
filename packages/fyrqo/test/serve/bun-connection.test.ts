/** What the server asks Bun about a request, and when: its visitor's address, and the time limit of its connection. */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { connect } from 'node:net'
import { serveBun } from '../../src/serve/hosts/bun.ts'
import { BunConnection, type BunListener } from '../../src/serve/hosts/bun-connection.ts'
import { idleLimit } from '../../src/serve/hosts/bun-idle.ts'
import type { Running } from '../../src/serve/shutdown.ts'
import { createHandler, json } from '../../src/server/index.ts'

const url = 'http://localhost/'

/** A listener that counts what is asked of it. */
function listener(address: string | undefined, tcp = true) {
  const asked: string[] = []
  const srv: BunListener['srv'] = {
    requestIP(request) {
      asked.push(`address of ${request.method}`)
      return address === undefined ? null : { address, family: 'IPv4', port: 1 }
    },
    timeout(_request, seconds) {
      asked.push(`limit ${seconds}`)
    },
    upgrade: () => false,
  }
  const at: BunListener = { srv, tcp, eager: false }
  return { at, srv, asked }
}

describe('the address of a visitor', () => {
  test('a GET asks for it when something reads it, and once', () => {
    const { at, asked } = listener('10.0.0.1')
    const connection = new BunConnection(at, new Request(url))
    expect(connection.gone).toBe(false)
    expect(asked).toEqual([])
    expect([connection.remoteAddress, connection.remoteAddress]).toEqual(['10.0.0.1', '10.0.0.1'])
    connection.answered()
    expect(connection.remoteAddress).toBe('10.0.0.1')
    expect(asked).toEqual(['address of GET'])
  })

  test.each(['POST', 'PUT', 'PATCH', 'DELETE'])(
    'a %s asks for it at once: nothing runs for a client that has left',
    (method) => {
      const { at, asked } = listener(undefined)
      expect(new BunConnection(at, new Request(url, { method })).gone).toBe(true)
      expect(asked).toEqual([`address of ${method}`])
    },
  )

  test('a client that has left is found out when the address is read', () => {
    const connection = new BunConnection(listener(undefined).at, new Request(url))
    expect(connection.remoteAddress).toBeUndefined()
    expect(connection.gone).toBe(true)
  })

  test('nobody has left on a Unix socket, which has no addresses', () => {
    const connection = new BunConnection(listener(undefined, false).at, new Request(url))
    expect(connection.remoteAddress).toBeUndefined()
    expect(connection.gone).toBe(false)
  })

  test('read after the answer it is too late, and from then on it is asked for at once', () => {
    const { at, asked } = listener('10.0.0.1')
    const late = new BunConnection(at, new Request(url))
    late.answered()
    expect(late.remoteAddress).toBeUndefined()
    expect(late.gone).toBe(false)
    const next = new BunConnection(at, new Request(url))
    expect(asked).toEqual(['address of GET'])
    next.answered()
    expect(next.remoteAddress).toBe('10.0.0.1')
  })
})

describe('the time limit of a connection', () => {
  test('only what has no body, on plain HTTP, goes without a call', () => {
    const spares = (method: string, secure: boolean) =>
      idleLimit({}, 5, secure).spares(new Request(url, { method }))
    expect(['GET', 'HEAD'].map((method) => spares(method, false))).toEqual([true, true])
    expect(['POST', 'PUT', 'DELETE'].map((method) => spares(method, false))).toEqual([
      false,
      false,
      false,
    ])
    expect(spares('GET', true)).toBe(false)
  })

  test('an answer that still goes out is followed, also after a request that was spared', () => {
    const { srv, asked } = listener('10.0.0.1')
    const limit = idleLimit({}, 5, false)
    // The next look is at the 33rd.
    for (let i = 0; i < 33; i++) limit.out(new Request(url), srv, false)
    expect(asked).toEqual(Array.from({ length: 32 }, () => 'address of GET'))
  })
})

describe('a handler that answers at once', () => {
  let running: Running | undefined
  afterAll(() => running?.stop())

  test('a client that falls silent after its answer is let go', async () => {
    running = await serveBun(() => new Response('hello'), {
      port: 0,
      host: '127.0.0.1',
      workers: 1,
      limits: { keepAliveTimeout: 1 },
    })
    const socket = connect(running.port, '127.0.0.1')
    const { promise, resolve } = Promise.withResolvers<void>()
    let got = ''
    socket.on('data', (d) => {
      got += d
    })
    socket.on('close', () => resolve())
    const sent = Date.now()
    socket.write('GET / HTTP/1.1\r\nHost: a\r\n\r\n')
    await promise
    expect(got).toEndWith('hello')
    // Bun counts in steps of 4 seconds.
    expect(Date.now() - sent).toBeLessThan(19_000)
  }, 30_000)
})

describe('the address in an app, on Bun', () => {
  const later = () => new Promise<void>((resolve) => setTimeout(resolve, 20))
  const seen: string[] = []
  const address = (platform: unknown): string => String(Object(platform).clientAddress)
  const route = (path: string, GET: (ctx: Ctx) => Response | Promise<Response>) => ({
    id: path,
    pattern: path,
    layouts: [],
    endpoint: { GET },
  })
  interface Ctx {
    platform: unknown
    defer: (task: () => unknown) => void
    audit: (event: string) => void
  }
  const app = createHandler({
    routes: [
      route('/now', (ctx) => json(address(ctx.platform))),
      route('/later', async (ctx) => {
        await later()
        return json(address(ctx.platform))
      }),
      route('/deferred', (ctx) => {
        ctx.defer(async () => {
          await later()
          seen.push(address(ctx.platform))
        })
        return json('deferred')
      }),
      route('/stream', (ctx) => {
        const body = new ReadableStream<Uint8Array>({
          async start(controller) {
            await later()
            controller.enqueue(new TextEncoder().encode(JSON.stringify(address(ctx.platform))))
            controller.close()
          },
        })
        return new Response(body)
      }),
    ],
    manifest: { islands: {}, loader: '' },
  })

  // Each on a listener of its own: one late read has every later request ask at once.
  test.each(['/now', '/later', '/deferred', '/stream'])('is there in %s', async (path) => {
    seen.length = 0
    const running = await serveBun(app, { port: 0, host: '127.0.0.1', workers: 1 })
    try {
      const answer: unknown = await (await fetch(new URL(path, running.url))).json()
      if (path === '/deferred') {
        const until = Date.now() + 5000
        while (seen.length === 0 && Date.now() < until) await later()
        expect(seen).toEqual(['127.0.0.1'])
      } else expect(answer).toBe('127.0.0.1')
    } finally {
      await running.stop()
    }
  })
})

// Bun 1.5 refuses a second line itself, so the server does not look for one there; older ones take the first.
describe('the `Host` of a request, on Bun', () => {
  let running: Running
  beforeAll(async () => {
    running = await serveBun((request) => new Response(new URL(request.url).host), {
      port: 0,
      host: '127.0.0.1',
      workers: 1,
    })
  })
  afterAll(() => running.stop())

  /** The status and the body of the answer to a request with these lines. */
  const ask = (...lines: string[]): Promise<string[]> =>
    new Promise((resolve, reject) => {
      let got = ''
      const socket = connect(running.port, '127.0.0.1', () =>
        socket.write([...lines, 'Connection: close', '', ''].join('\r\n')),
      )
      socket.on('data', (d) => {
        got += d
      })
      socket.on('error', reject)
      socket.on('close', () =>
        resolve([got.split(' ')[1] ?? '', got.slice(got.indexOf('\r\n\r\n') + 4)]),
      )
    })

  test('one line is the host of the address', async () => {
    expect(await ask('GET / HTTP/1.1', 'Host: a.test')).toEqual(['200', 'a.test'])
  })

  test.each([
    ['two', ['GET / HTTP/1.1', 'Host: a.test', 'Host: b.test']],
    ['two of the same', ['GET / HTTP/1.1', 'Host: a.test', 'Host: a.test']],
    ['two apart', ['GET / HTTP/1.1', 'Host: a.test', 'X-Other: 1', 'host: b.test']],
    ['an empty first', ['GET / HTTP/1.1', 'Host: ', 'Host: b.test']],
    ['an empty second', ['GET / HTTP/1.1', 'Host: a.test', 'Host: ']],
    ['two behind a whole address', ['GET http://c.test/ HTTP/1.1', 'Host: a.test', 'Host: b.test']],
    ['two in one line', ['GET / HTTP/1.1', 'Host: a.test, b.test']],
    ['two in one line, without a space', ['GET / HTTP/1.1', 'Host: a.test,b.test']],
    ['two with HTTP/1.0', ['GET / HTTP/1.0', 'Host: a.test', 'Host: b.test']],
  ])('refused: %s', async (_, lines) => {
    expect((await ask(...lines))[0]).toBe('400')
  })
})
