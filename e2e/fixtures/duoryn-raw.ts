/**
 * What goes between a visitor and the server behind a server in Duoryn, byte by byte (`duoryn-suite.ts`): bodies in
 * parts, addresses in odd forms, long headers, and requests that two servers could read in two ways.
 */
import { expect, test } from 'bun:test'
import { createConnection } from 'node:net'

/** Routes for these tests, which stay JavaScript. */
export const RAW_FILES = {
  'src/routes/api/echo/[...rest]/+server.ts': `import { appendFileSync } from 'node:fs'
const answer = async (request) => {
  const url = new URL(request.url)
  if (url.searchParams.has('second')) appendFileSync(process.env.SEEN, 'second\\n')
  const body = await request.text()
  return new Response(JSON.stringify([request.method, url.pathname + url.search, body, request.headers.get('expect')]))
}
export const GET = ({ request }) => answer(request)
export const POST = ({ request }) => answer(request)\n`,
  'src/routes/api/heads/+server.ts': `export const GET = ({ url }) => {
  const headers = new Headers({ 'content-security-policy': 'x'.repeat(Number(url.searchParams.get('size'))) })
  for (let i = 0; i < 5; i++) headers.append('set-cookie', \`c\${i}=\${i}; Path=/\`)
  return new Response('heads', { headers })
}\n`,
  'src/routes/api/long/+server.ts': `export const GET = ({ url }) => {
  const bytes = new Uint8Array(Number(url.searchParams.get('size')))
  return new Response(url.searchParams.has('parts') ? new Blob([bytes]).stream() : bytes)
}\n`,
  // Every line is another one, in parts smaller than any buffer.
  'src/routes/api/lines/+server.ts': `const text = Array.from({ length: 400_000 }, (_, i) => 'line ' + i + '\\n').join('')
const bytes = new TextEncoder().encode(text)
export const GET = ({ url }) => {
  if (url.searchParams.has('whole')) return new Response(bytes)
  let at = 0
  return new Response(new ReadableStream({
    pull(c) {
      c.enqueue(bytes.slice(at, (at += 16_000)))
      if (at >= bytes.length) c.close()
    },
  }))
}\n`,
}

interface Server {
  url: string
  said: () => string
  seen: () => string[]
}

/** Sends `parts`, with a pause between them, and gives all that comes until the connection ends or `done` holds. */
function sent(
  { url }: Server,
  parts: string[],
  done: (text: string) => boolean = () => false,
): Promise<string> {
  const socket = createConnection(Number(new URL(url).port), '127.0.0.1')
  let text = ''
  return new Promise((resolve) => {
    // One that answers nothing at all has 3 seconds.
    const late = setTimeout(() => socket.destroy(), 3000)
    socket.on('data', (data) => {
      text += data
      if (done(text)) socket.destroy()
    })
    socket.on('error', () => {})
    socket.on('close', () => {
      clearTimeout(late)
      resolve(text)
    })
    const next = (i: number): void => {
      const part = parts[i]
      if (part === undefined || socket.destroyed) return
      socket.write(part)
      setTimeout(() => next(i + 1), 50)
    }
    next(0)
  })
}

const END = 'connection: close\r\n\r\n'
const statusOf = (text: string): string => text.slice(9, 12)
const bodyOf = (text: string): string => text.slice(text.lastIndexOf('\r\n\r\n') + 4)
/**
 * Takes an answer slowly through a small buffer, which must be set before the connection opens: `node:net` cannot. The
 * server then has to wait in the middle of a part, again and again.
 */
const SLOW = `import socket, sys, time
s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, int(sys.argv[2]))
s.connect(('127.0.0.1', int(sys.argv[1])))
s.sendall(b'GET ' + sys.argv[3].encode() + b' HTTP/1.1\\r\\nhost: a\\r\\nconnection: close\\r\\n\\r\\n')
size = 0
while data := s.recv(65536):
    sys.stdout.buffer.write(data)
    size += len(data)
    if size % 7 == 0: time.sleep(0.01)
`

/** What a body in chunks says. */
function inOne(body: Buffer): Buffer {
  const parts: Buffer[] = []
  for (let at = 0; at < body.length; ) {
    const end = body.indexOf('\r\n', at)
    const size = Number.parseInt(body.toString('latin1', at, end), 16)
    if (!(size > 0)) break
    parts.push(body.subarray(end + 2, end + 2 + size))
    at = end + 4 + size
  }
  return Buffer.concat(parts)
}

const SECOND = 'GET /api/echo/a?second HTTP/1.1\r\nhost: a\r\n\r\n'

/** Requests whose end two servers could see at two places. Each has another request in what may be its body. */
const TWO_WAYS: Record<string, string> = {
  'a length and chunks': `content-length: 4\r\ntransfer-encoding: chunked\r\n\r\n0\r\n\r\n${SECOND}`,
  'two lengths': `content-length: 0\r\ncontent-length: ${SECOND.length}\r\n\r\n${SECOND}`,
  'a list of lengths': `content-length: 0, ${SECOND.length}\r\n\r\n${SECOND}`,
  'a length with a sign': `content-length: +0\r\n\r\n${SECOND}`,
  'an unknown coding': `transfer-encoding: xchunked\r\n\r\n0\r\n\r\n${SECOND}`,
  'chunks inside of another coding': `transfer-encoding: chunked, identity\r\n\r\n0\r\n\r\n${SECOND}`,
  'a blank before the colon': `transfer-encoding : chunked\r\n\r\n0\r\n\r\n${SECOND}`,
  'a header that goes on in the next line': `x-a: b\r\n transfer-encoding: chunked\r\n\r\n0\r\n\r\n${SECOND}`,
  'a chunk without a right size': `transfer-encoding: chunked\r\n\r\n0x0\r\n\r\n${SECOND}`,
}

/** `servers`: the one in Duoryn, and the same app without it. */
export function rawTests(servers: () => { duo: Server; alone: Server }, lanes: boolean): void {
  test('addresses and bodies arrive as they were sent', async () => {
    const { duo, alone } = servers()
    const head = (method: string, path: string): string =>
      `${method} /api/echo/${path} HTTP/1.1\r\nhost: a\r\n`
    const chunks = ['4;name=value\r\nab', 'cd\r\n', '3\r\nefg\r\n0', '\r\n\r\n']
    const all: string[][] = [
      ...['a//b', 'a%2Fb%2e?x=%zz&y=%C3%A9&&x', 'a;b=c?a+b=c%20d', '~a!$*,:@?q=a/b?c'].map(
        (path) => [head('GET', path) + END],
      ),
      [`${head('POST', 'a')}transfer-encoding: chunked\r\n${END}`, ...chunks],
      [`${head('POST', 'a')}content-length: 6\r\n${END}abc`, 'def'],
      [`${head('POST', 'a')}content-length: 0\r\n${END}`],
      [`${head('POST', 'a')}${END}`],
    ]
    for (const parts of all) {
      const got = await sent(duo, parts)
      expect([parts[0], statusOf(got)]).toEqual([parts[0], '200'])
      expect(bodyOf(got)).toBe(bodyOf(await sent(alone, parts)))
    }
  }, 30_000)

  test('a body that waits for `100 Continue` gets it', async () => {
    const head =
      'POST /api/echo/a HTTP/1.1\r\nhost: a\r\nexpect: 100-continue\r\ncontent-length: 2\r\n'
    const got = await sent(servers().duo, [head + END, '', '', 'ok'])
    expect(got).toStartWith('HTTP/1.1 100 Continue\r\n\r\n')
    expect(bodyOf(got)).toContain('"ok"')
  })

  test('a request that stops in its body does not run', async () => {
    const { duo } = servers()
    const before = duo.seen().length
    const head = 'POST /api/echo/a?second HTTP/1.1\r\nhost: a\r\ncontent-length: 9\r\n\r\nabc'
    const port = Number(new URL(duo.url).port)
    const socket = createConnection(port, '127.0.0.1', () => socket.end(head))
    await new Promise((done) => socket.on('close', done).resume())
    await Bun.sleep(200)
    expect(duo.seen().length).toBe(before)
  })

  test('no visitor can say who asks, however the header is written', async () => {
    const { duo } = servers()
    const { hostname } = new URL(duo.url)
    const forms = [
      'x-fyrqo-peer: 192.0.2.9\r\n',
      'X-FYRQO-Peer:192.0.2.9\r\n',
      'x-fyrqo-peer:\t192.0.2.9 \r\n',
      'x-fyrqo-peer: 192.0.2.8\r\nX-Fyrqo-Peer: 192.0.2.9\r\n',
      'x-fyrqo-peer:\r\n',
      'x-fyrqo-peer: 192.0.2.9\r\nconnection: x-fyrqo-peer\r\n',
      'connection: close, X-Fyrqo-Peer\r\n',
      'x_fyrqo_peer: 192.0.2.9\r\n',
    ]
    for (const form of forms) {
      const who = await sent(duo, [`GET /api/who HTTP/1.1\r\nhost: a\r\n${form}${END}`])
      expect([form, JSON.parse(bodyOf(who)).ip]).toEqual([form, hostname])
      const all = await sent(duo, [`GET /api/users/me HTTP/1.1\r\nhost: a\r\n${form}${END}`])
      expect(JSON.parse(bodyOf(all))).not.toHaveProperty('x-fyrqo-peer')
    }
    // Behind the body, where a header may stand too.
    const trailer = `transfer-encoding: chunked\r\n${END}1\r\na\r\n0\r\nx-fyrqo-peer: 192.0.2.9\r\n\r\n`
    const who = await sent(duo, [`GET /api/who HTTP/1.1\r\nhost: a\r\n${trailer}`])
    expect(statusOf(who) === '400' || JSON.parse(bodyOf(who)).ip === hostname).toBe(true)
    // Forms that a server could take for the header, and that are none.
    for (const form of ['x-fyrqo-peer : 192.0.2.9\r\n', 'x-a: b\r\n x-fyrqo-peer: 192.0.2.9\r\n']) {
      const got = await sent(duo, [`GET /api/who HTTP/1.1\r\nhost: a\r\n${form}${END}`])
      expect([form, statusOf(got)]).toEqual([form, '400'])
    }
  })

  test('what a proxy may say of a visitor means what it means without the program', async () => {
    const { duo, alone } = servers()
    const said = [
      'x-forwarded-for: 192.0.2.1',
      'x-forwarded-for: 192.0.2.2, 192.0.2.3',
      'X-Forwarded-Host: other.example',
      'x-forwarded-proto: https',
      'x-forwarded-port: 1',
      'x-forwarded-prefix: /p',
      'x-real-ip: 192.0.2.4',
      'forwarded: for=192.0.2.5;proto=https;host=other.example',
      'cf-connecting-ip: 192.0.2.6',
      'x-request-id: abcdefgh-1',
      'x-fyrqo-channel-visitor: "a"',
    ]
    const names = said.map((line) => line.slice(0, line.indexOf(':')))
    for (const more of ['', `connection: ${names.join(', ')}\r\n`])
      for (const path of ['/api/who', '/api/users/me']) {
        const head = `GET ${path} HTTP/1.1\r\nhost: a\r\n${said.join('\r\n')}\r\n${more}${END}`
        const [got, want] = await Promise.all([duo, alone].map((s) => sent(s, [head])))
        const [seen, wanted] = [got, want].map((text = '') => JSON.parse(bodyOf(text)))
        // Two processes answer.
        expect({ ...seen, pid: 0 }).toEqual({ ...wanted, pid: 0 })
      }
  })

  for (const [name, rest] of Object.entries(TWO_WAYS))
    test(`${name}: refused, and nothing behind it runs`, async () => {
      const { duo } = servers()
      const before = duo.seen().length
      const got = await sent(duo, [`POST /api/echo/a HTTP/1.1\r\nhost: a\r\n${rest}`])
      expect(statusOf(got)).toMatch(/^(400|501)$/)
      expect(got.split('HTTP/1.1 ').length).toBe(2)
      expect(duo.seen().length).toBe(before)
    })

  test('two requests in one packet get two answers, in their order', async () => {
    const two = ['one', 'two'].map((a) => `GET /api/echo/${a} HTTP/1.1\r\nhost: a\r\n`)
    const got = await sent(servers().duo, [`${two[0]}\r\n${two[1]}${END}`])
    expect(got.match(/\/api\/echo\/(one|two)/g)).toEqual(['/api/echo/one', '/api/echo/two'])
  })

  test('long headers of an answer arrive, and past 32 KB there is an error and no half answer', async () => {
    const { duo, alone } = servers()
    const ask = async ({ url }: Server, size: number) => {
      const answer = await fetch(`${url}/api/heads?size=${size}`)
      const { headers } = answer
      const long = headers.get('content-security-policy')
      return [answer.status, long?.length, headers.getSetCookie(), await answer.text()]
    }
    expect(await ask(duo, 31_000)).toEqual(await ask(alone, 31_000))
    const [status, long, cookies] = await ask(duo, 33_000)
    expect([status, long, cookies]).toEqual([lanes ? 500 : 502, undefined, []])
    expect(duo.said()).toContain('at most 32768 bytes')
    expect((await ask(duo, 10))[0]).toBe(200)
  })

  test('an answer of any length says its length, also to a question for the head alone', async () => {
    const { duo, alone } = servers()
    const ask = async ({ url }: Server, method: string, search: string) => {
      const answer = await fetch(`${url}/api/long?size=${search}`, { method })
      const { status, headers } = answer
      const said = headers.get('content-length')
      const { length } = await answer.bytes()
      // Bun sees the blob behind this stream and names its size. A server that gets only the stream sends it in chunks.
      if (method === 'GET' && search === '9000000&parts') {
        expect([null, `${length}`]).toContain(said)
        return [method, search, status, length]
      }
      return [method, search, status, said, length]
    }
    const whole = 4 * 1024 * 1024
    for (const size of [
      '0',
      '1000',
      `${whole}`,
      `${whole + 1}`,
      '9000000',
      '1000&parts',
      '9000000&parts',
    ])
      for (const method of ['GET', 'HEAD'])
        expect(await ask(duo, method, size)).toEqual(await ask(alone, method, size))
    // The connection holds after each of them.
    const two = [`HEAD /api/long?size=9000000`, 'GET /api/echo/after'].map(
      (a) => `${a} HTTP/1.1\r\nhost: a\r\n`,
    )
    const got = await sent(duo, [`${two[0]}\r\n${two[1]}${END}`])
    expect(got).toContain('/api/echo/after')
  }, 30_000)

  test.each(['/api/lines', '/api/lines?whole'])(
    'visitors who read %s slowly get every byte as it was sent',
    async (path) => {
      const { duo, alone } = servers()
      const want = Buffer.from(await (await fetch(`${alone.url}${path}`)).arrayBuffer())
      // Longer than what the program passes on at once.
      expect(want.length).toBeGreaterThan(4 * 1024 * 1024)
      const port = new URL(duo.url).port
      const read = async (_: unknown, i: number): Promise<boolean> => {
        const client = Bun.spawn(['python3', '-I', '-c', SLOW, port, `${2048 << (i % 4)}`, path])
        const answer = Buffer.from(await new Response(client.stdout).arrayBuffer())
        const body = answer.subarray(answer.indexOf('\r\n\r\n') + 4)
        return (path.endsWith('whole') ? body : inOne(body)).equals(want)
      }
      const all = await Promise.all(Array.from({ length: 12 }, read))
      expect(all).toEqual(all.map(() => true))
    },
    60_000,
  )
}
