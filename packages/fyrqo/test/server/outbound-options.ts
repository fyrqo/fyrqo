/**
 * Each option of the platform's `fetch`, sent once with the platform's own and once with the one server code gets
 * (`src/server/outbound.ts`): the answer, and what the servers saw. Runs on Bun and on Node (`outbound-node.ts`);
 * `outbound-options.test.ts` compares.
 */
import { createServer, type IncomingMessage, type RequestListener, type Server } from 'node:http'
import { createServer as createSecureServer } from 'node:https'
import { fetch as wrapped } from '../../src/server/outbound.ts'

type Args = [RequestInfo | URL, RequestInit?]
/** A case's name, what the platform's `fetch` gave, and what the wrapper gave. */
export type Row = [name: string, platform: string, wrapper: string]
export interface Setup {
  /** A certificate and its key (PEM), for `tls` and `dispatcher`. */
  cert?: string
  key?: string
  /** A path for a Unix socket. */
  socket: string
}

const BUN = 'bun' in process.versions
let seen: string[] = []

/** Headers a comparison leaves out: the wrapper's own `User-Agent`, and the ports the servers got. */
const UNCOMPARED = new Set(['host', 'user-agent'])

function record(name: string, req: IncomingMessage, body: Buffer): void {
  const headers = Object.entries(req.headers).filter(([k]) => !UNCOMPARED.has(k))
  const type = req.headers['content-type'] ?? ''
  // A form has another boundary each time: whether its body has it is what counts.
  const boundary = /^multipart\/form-data; ?boundary="?([^"]+)/.exec(type)?.[1]
  const shown = boundary
    ? headers.filter(([k]) => k !== 'content-type' && k !== 'content-length')
    : headers
  const text = body.toString('latin1')
  const sent = boundary ? `a form, its boundary ${text.includes(`--${boundary}--`)}` : text
  seen.push(`${name}: ${req.method} ${req.url} ${JSON.stringify(shown)} ${sent}`)
}

/** `/to?<status>&<location>` answers with a redirect (without a location when none is given). */
const answers =
  (name: string): RequestListener =>
  (req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      record(name, req, Buffer.concat(chunks))
      const url = new URL(req.url ?? '/', 'http://x')
      if (url.pathname === '/to') {
        const [status, to] = url.search.slice(1).split(/&(.*)/s)
        const location = to ? { location: to } : {}
        res.writeHead(Number(status), { 'set-cookie': 'state=1', ...location })
        return res.end('moved')
      }
      if (url.pathname === '/utf-8') {
        res.writeHead(302, { location: Buffer.from('/ü').toString('latin1') })
        return res.end()
      }
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end(`${name} ${url.pathname}`)
    })
  }

async function listen(server: Server, at?: string): Promise<string> {
  await new Promise<void>((done) => {
    if (at === undefined) server.listen(0, '127.0.0.1', done)
    else server.listen(at, done)
  })
  const address = server.address()
  return address && typeof address === 'object' ? `127.0.0.1:${address.port}` : ''
}

/** One call's outcome: the answer or the reason it failed, then each request a server got. */
async function outcome(send: typeof wrapped, args: () => Args): Promise<string> {
  seen = []
  let out: string
  try {
    const r = await send(...args())
    const head = [r.status, r.type, r.redirected, r.url, r.headers.get('location')]
    out = [...head, r.headers.get('set-cookie'), await r.text()].join(' | ')
  } catch (e) {
    let reason: unknown = e
    while (reason instanceof Error && reason.cause !== undefined) reason = reason.cause
    out = `throws ${reason instanceof Error ? reason.message : String(reason)}`
  }
  return [out, ...seen].join('\n').replace(/127\.0\.0\.1:\d+/g, 'host')
}

/** The error of a call nothing answers, as code reads it: its own message, and the reason's code. */
async function refusal(send: typeof wrapped, url: string): Promise<string> {
  try {
    return String((await send(url)).status)
  } catch (e) {
    const cause: unknown = e instanceof Error ? e.cause : undefined
    return `${e}, ${cause instanceof Error && 'code' in cause ? cause.code : 'no code'}`
  }
}

const bytes = (text: string) => new TextEncoder().encode(text)
const form = (): FormData => {
  const f = new FormData()
  f.set('note', 'hi')
  f.set('file', new File(['data'], 'x.txt', { type: 'text/plain' }))
  return f
}
const stream = (): ReadableStream =>
  new ReadableStream({
    start(c) {
      c.enqueue(bytes('streamed'))
      c.close()
    },
  })
async function* parts(): AsyncGenerator<Uint8Array> {
  yield bytes('one ')
  yield bytes('two')
}

/** Options as a host adds them (`proxy`, `duplex`): not in the standard's type. */
const given = (options: object): RequestInit => Object.assign({}, options)
const text = { method: 'POST', body: 'b', headers: { 'content-type': 'text/x' } }

function redirectCases(http: string): Record<string, () => Args> {
  const cases: Record<string, () => Args> = {}
  const targets = {
    'a 302': '/to?302&/end',
    'a 307': '/to?307&/end',
    'a 302 without a location': '/to?302',
    'a 300': '/to?300&/end',
    'a 200': '/end',
    'a 302 to UTF-8': '/utf-8',
  }
  for (const redirect of ['follow', 'manual', 'error'] as const)
    for (const [name, path] of Object.entries(targets)) {
      const url = http + path
      cases[`redirect ${redirect}: ${name}`] = () => [url, { redirect }]
      cases[`redirect ${redirect}: ${name}, a POST`] = () => [url, { redirect, ...text }]
      cases[`redirect ${redirect} in a Request: ${name}`] = () => [new Request(url, { redirect })]
      cases[`redirect ${redirect} in a Request given as the options: ${name}`] = () => [
        url,
        new Request('http://x/', { redirect }),
      ]
    }
  return cases
}

function standardCases(http: string, path: string): Record<string, () => Args> {
  const url = http + path
  const aborted = () => AbortSignal.abort(new Error('the caller stopped'))
  return {
    'cache no-store': () => [url, { cache: 'no-store' }],
    'cache no-cache': () => [url, { cache: 'no-cache' }],
    'cache in a Request': () => [new Request(url, { cache: 'reload' })],
    'cache in a Request given as the options': () => [
      url,
      new Request('http://x/', { cache: 'no-store' }),
    ],
    'credentials omit': () => [
      url,
      { credentials: 'omit', headers: { cookie: 'a=1', authorization: 'Bearer t' } },
    ],
    'keepalive false': () => [url, { keepalive: false }],
    'mode no-cors': () => [url, { mode: 'no-cors' }],
    referrer: () => [url, { referrer: `${http}/from`, referrerPolicy: 'unsafe-url' }],
    'an aborted signal': () => [url, { signal: aborted() }],
    'an aborted signal in a Request': () => [new Request(url, { signal: aborted() })],
    'signal null over that of a Request': () => [
      new Request(url, { signal: aborted() }),
      { signal: null },
    ],
  }
}

function bodyCases(http: string): Record<string, () => Args> {
  const url = `${http}/end`
  const post = (body: unknown) => (): Args => [url, given({ method: 'POST', body, duplex: 'half' })]
  return {
    'a form': post(form()),
    'a form in a Request': () => [new Request(url, { method: 'POST', body: form() })],
    URLSearchParams: post(new URLSearchParams({ a: 'ü' })),
    'a Blob': post(new Blob(['b'], { type: 'image/png' })),
    bytes: post(bytes('bytes')),
    'a stream': () => post(stream())(),
    'an async iterable': () => post(parts())(),
    'text in a Request, with headers in the options': () => [
      new Request(url, text),
      { headers: { 'x-a': '1' } },
    ],
    'text in a Request, a null body in the options': () => [new Request(url, text), { body: null }],
    'a Request given as the options': () => [url, new Request('http://x/', text)],
  }
}

/** The calls most code makes: a method, headers and text, which go out without a `Request` made first. */
function ordinaryCases(http: string, path: string): Record<string, () => Args> {
  const url = http + path
  const cases: Record<string, () => Args> = {
    'no options': () => [url],
    'a URL': () => [new URL(url)],
    'options without a value': () => [url, given({ method: undefined, body: undefined })],
    'headers as pairs': () => [
      url,
      {
        headers: [
          ['x-a', '1'],
          ['x-a', '2'],
        ],
      },
    ],
    'a method in small letters': () => [url, { ...text, method: 'post' }],
    'a method that is no word': () => [url, { method: 'A B' }],
    'a header that is no word': () => [url, { headers: { 'a b': '1' } }],
    'a signal that never ends it': () => [url, { signal: new AbortController().signal }],
  }
  // Bun's `fetch` leaves out the type of a text, which the wrapper adds (`outbound.test.ts`).
  if (!BUN)
    for (const body of ['b', ''])
      cases[`the text "${body}" without a type`] = () => [url, { method: 'POST', body }]
  for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])
    cases[`${method} with headers`] = () => [
      url,
      { method, headers: { 'x-a': '1', cookie: 'c=1' } },
    ]
  return cases
}

/** What Bun adds: a proxy, a Unix socket, TLS settings. */
function bunCases(at: Hosts, setup: Setup, path: string): Record<string, () => Args> {
  const [url, proxy] = [at.http + path, at.proxy]
  const cases: Record<string, () => Args> = {
    proxy: () => [url, given({ proxy })],
    'proxy with headers': () => [url, given({ proxy: { url: proxy, headers: { 'x-p': '1' } } })],
    'proxy, a POST': () => [url, given({ proxy, ...text })],
    'proxy with a Request': () => [new Request(url, text), given({ proxy })],
    unix: () => [url, given({ unix: setup.socket })],
    decompress: () => [url, given({ decompress: false })],
  }
  if (at.https)
    cases['tls with the certificate'] = () => [at.https + path, given({ tls: { ca: setup.cert } })]
  return cases
}

/** What Node adds: a dispatcher, here one that says what it sent and hands it to the built-in one. */
function nodeCases(http: string, path: string): Record<string, () => Args> {
  const builtIn = (): unknown =>
    ['2', '1']
      .map((n): unknown => Reflect.get(globalThis, Symbol.for(`undici.globalDispatcher.${n}`)))
      .find((d) => d !== undefined)
  const dispatcher = {
    dispatch(options: { method: string; path: string }, handler: unknown): unknown {
      seen.push(`dispatcher: ${options.method} ${options.path}`)
      return (builtIn() as { dispatch(o: unknown, h: unknown): unknown }).dispatch(options, handler)
    },
  }
  return {
    dispatcher: () => [http + path, given({ dispatcher })],
    'dispatcher, a POST': () => [http + path, given({ dispatcher, ...text })],
    'dispatcher with a Request': () => [new Request(http + path), given({ dispatcher })],
  }
}

interface Hosts {
  http: string
  proxy: string
  https: string | undefined
}

export async function compare(setup: Setup): Promise<Row[]> {
  const { cert, key } = setup
  const servers = ['target', 'other', 'proxy', 'socket'].map((n) => createServer(answers(n)))
  const [target, other, proxy, socket] = servers as [Server, Server, Server, Server]
  const at: Hosts = {
    http: `http://${await listen(target)}`,
    proxy: `http://${await listen(proxy)}`,
    https: undefined,
  }
  const elsewhere = `http://${await listen(other)}`
  if (cert && key) {
    const secure = createSecureServer({ cert, key }, answers('secure'))
    servers.push(secure)
    at.https = `https://${await listen(secure)}`
  }
  if (BUN) await listen(socket, setup.socket)
  const cases = { ...redirectCases(at.http), ...bodyCases(at.http) }
  const paths = { '': '/end', ', after a redirect': '/to?302&/end' }
  for (const [when, path] of Object.entries(paths)) {
    const own = BUN ? bunCases(at, setup, path) : nodeCases(at.http, path)
    for (const [name, args] of Object.entries({
      ...ordinaryCases(at.http, path),
      ...standardCases(at.http, path),
      ...own,
    }))
      cases[name + when] = args
  }
  if (BUN)
    cases['unix, after a redirect to another origin'] = () => [
      `${at.http}/to?302&${elsewhere}/end`,
      given({ unix: setup.socket }),
    ]
  const rows: Row[] = []
  for (const [name, args] of Object.entries(cases))
    rows.push([name, await outcome(globalThis.fetch, args), await outcome(wrapped, args)])
  for (const s of servers) {
    s.closeAllConnections()
    s.close()
  }
  // Bun's own error is another one: `fetch failed` is the message on every host.
  if (!BUN) {
    const closed = createServer()
    const nobody = `http://${await listen(closed)}`
    await new Promise((done) => closed.close(done))
    rows.push([
      'a refused connection',
      await refusal(globalThis.fetch, nobody),
      await refusal(wrapped, nobody),
    ])
  }
  return rows
}
