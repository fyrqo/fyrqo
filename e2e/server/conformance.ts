/**
 * One conformance suite for Fyrqo's servers: @fyrqo/serve on Bun, Node and Deno, and the Rust
 * fyrqo-server. Each runs the same app (`js-server.ts` / `examples/conformance.rs`) and must
 * answer every check the same way. Servers run one at a time (small machines).
 *
 *   bun e2e/server/conformance.ts                # all
 *   bun e2e/server/conformance.ts rust bun       # some
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { CONNECTION_FIRST } from '../../packages/fyrqo/src/config/defaults/hosts.ts'

const root = join(import.meta.dir, '..', '..')
const work = mkdtempSync(join(tmpdir(), 'fyrqo-conformance-'))
const site = join(work, 'site')
mkdirSync(join(site, '_fyrqo'), { recursive: true })
writeFileSync(join(site, 'file.txt'), '0123456789')
writeFileSync(join(site, 'about.html'), '<h1>about</h1>')
writeFileSync(join(site, '_fyrqo', 'app-1.js'), `console.log(${JSON.stringify('x'.repeat(2000))})`)
writeFileSync(join(site, '.secret'), 'no')
mkdirSync(join(site, '.well-known'))
for (const name of ['security.txt', '.secret']) writeFileSync(join(site, '.well-known', name), name)

async function bundle(target: 'node'): Promise<string> {
  const out = join(work, 'bundle')
  const r = await Bun.build({
    entrypoints: [join(import.meta.dir, 'js-server.ts')],
    outdir: out,
    target,
    format: 'esm',
    naming: 'server.mjs',
  })
  if (!r.success) throw new Error(r.logs.join('\n'))
  return join(out, 'server.mjs')
}

const cargoBin = join(process.env.HOME ?? '', '.cargo', 'bin')

const servers: Record<string, () => Promise<string[]>> = {
  bun: async () => ['bun', join(import.meta.dir, 'js-server.ts')],
  node: async () => ['node', await bundle('node')],
  deno: async () => ['deno', 'run', '-A', await bundle('node')],
  rust: async () => {
    const r = Bun.spawnSync(
      ['cargo', 'build', '-q', '-p', 'fyrqo-server', '--example', 'conformance'],
      {
        cwd: root,
        env: { ...process.env, PATH: `${cargoBin}:${process.env.PATH}` },
        stderr: 'inherit',
      },
    )
    if (r.exitCode !== 0) throw new Error('cargo build failed')
    const target = process.env.CARGO_TARGET_DIR ?? join(root, 'target')
    return [join(target, 'debug', 'examples', 'conformance')]
  },
}

/** A collector that is always busy, and how often it was asked. */
let asked = 0
const collector = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request) {
    await request.arrayBuffer()
    asked++
    return new Response('', { status: 503, headers: { 'retry-after': '600' } })
  },
})

type Check = [string, (base: string) => Promise<true | string>]
const ok = (cond: boolean, why: unknown): true | string => (cond ? true : String(why))
/** `FYRQO_PROFILE_TOKEN` in both apps' `env`: `Server-Timing` goes to requests that carry it. */
const PROFILE_TOKEN = 'conformance-profile'
/** One GET whose header lines go out byte for byte, one character each: `fetch` would encode or refuse some. */
const rawGet = (base: string, path: string, ...lines: string[]) =>
  rawAsk(base, `GET ${path}`, ...lines)
const rawAsk = (base: string, asked: string, ...lines: string[]) =>
  new Promise<string>((resolve, reject) => {
    const head = [`${asked} HTTP/1.1`, 'Host: internal', 'Connection: close', ...lines]
    let answer = ''
    const socket = connect(Number(new URL(base).port), '127.0.0.1')
    socket.write(Buffer.from(`${head.join('\r\n')}\r\n\r\n`, 'latin1'))
    socket.on('data', (d) => {
      answer += d.toString()
    })
    socket.on('close', () => resolve(answer))
    socket.on('error', reject)
  })
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

const checks: Check[] = [
  [
    'WebSocket channel (upgrade, frames, RPC)',
    async (b) => {
      const ws = new WebSocket(`${b.replace('http', 'ws')}/_fyrqo/ch/echo`)
      const frames: Record<string, unknown>[] = []
      ws.onmessage = (e) => frames.push(JSON.parse(String(e.data)))
      const opened = await new Promise<boolean>((resolve) => {
        ws.onopen = () => resolve(true)
        ws.onerror = () => resolve(false)
      })
      if (!opened) return 'did not open'
      ws.send(JSON.stringify({ t: 'rpc', id: 1, m: 'say', d: { x: 'é'.repeat(300) } }))
      ws.send('{"t":"ping"}')
      for (let i = 0; i < 100 && frames.length < 3; i++) await Bun.sleep(10)
      ws.close()
      const [hello, ...answers] = frames.map((frame) => JSON.stringify(frame))
      // The ping is answered at once, also while the call is at work.
      const expected = [
        JSON.stringify({ t: 'pong' }),
        JSON.stringify({ t: 'rpc', id: 1, d: { x: 'é'.repeat(300) } }),
      ]
      return ok(
        frames[0]?.t === 'hello' && answers.sort().join() === expected.join(),
        `${hello} ${answers}`.slice(0, 300),
      )
    },
  ],
  [
    'static file + validators',
    async (b) => {
      const r = await fetch(`${b}/file.txt`)
      const t = await r.text()
      return ok(
        t === '0123456789' &&
          r.headers.get('content-length') === '10' &&
          /^W\//.test(r.headers.get('etag') ?? '') &&
          !!r.headers.get('last-modified') &&
          r.headers.get('accept-ranges') === 'bytes' &&
          r.headers.get('content-type') === 'text/plain; charset=utf-8',
        [t, ...r.headers],
      )
    },
  ],
  [
    'pretty URL → .html',
    async (b) => ok((await (await fetch(`${b}/about`)).text()) === '<h1>about</h1>', 'no'),
  ],
  [
    'If-None-Match → 304',
    async (b) => {
      const tag = (await fetch(`${b}/file.txt`)).headers.get('etag') ?? ''
      const r = await fetch(`${b}/file.txt`, { headers: { 'if-none-match': tag } })
      return ok(r.status === 304, r.status)
    },
  ],
  [
    'If-Modified-Since → 304',
    async (b) => {
      const lm = (await fetch(`${b}/file.txt`)).headers.get('last-modified') ?? ''
      return ok(
        (await fetch(`${b}/file.txt`, { headers: { 'if-modified-since': lm } })).status === 304,
        lm,
      )
    },
  ],
  [
    'Range → 206',
    async (b) => {
      const r = await fetch(`${b}/file.txt`, { headers: { range: 'bytes=3-4' } })
      return ok(
        r.status === 206 &&
          (await r.text()) === '34' &&
          r.headers.get('content-range') === 'bytes 3-4/10',
        r.status,
      )
    },
  ],
  [
    'bad Range → 416',
    async (b) => {
      const r = await fetch(`${b}/file.txt`, { headers: { range: 'bytes=50-60' } })
      return ok(r.status === 416 && r.headers.get('content-range') === 'bytes */10', r.status)
    },
  ],
  [
    'If-Range: a weak ETag sends the whole file, the Last-Modified date resumes',
    async (b) => {
      const whole = await fetch(`${b}/file.txt`)
      const tag = whole.headers.get('etag') ?? ''
      const lm = whole.headers.get('last-modified') ?? ''
      const weak = await fetch(`${b}/file.txt`, {
        headers: { range: 'bytes=3-4', 'if-range': tag },
      })
      const dated = await fetch(`${b}/file.txt`, {
        headers: { range: 'bytes=3-4', 'if-range': lm },
      })
      return ok(
        weak.status === 200 && (await weak.text()).length === 10 && dated.status === 206,
        `${weak.status} ${dated.status}`,
      )
    },
  ],
  [
    'HEAD with a Range describes the whole file',
    async (b) => {
      const r = await fetch(`${b}/file.txt`, { method: 'HEAD', headers: { range: 'bytes=3-4' } })
      return ok(
        r.status === 200 &&
          r.headers.get('content-length') === '10' &&
          r.headers.get('content-range') === null,
        r.status,
      )
    },
  ],
  [
    'HEAD has headers, no body',
    async (b) => {
      const r = await fetch(`${b}/file.txt`, { method: 'HEAD' })
      return ok(r.headers.get('content-length') === '10' && (await r.text()) === '', r.status)
    },
  ],
  [
    'hashed assets immutable + compressed',
    async (b) => {
      const r = await fetch(`${b}/_fyrqo/app-1.js`, {
        headers: { 'accept-encoding': 'br' },
        decompress: false,
      } as RequestInit)
      const body = brotliDecompressSync(Buffer.from(await r.arrayBuffer())).toString()
      return ok(
        r.headers.get('cache-control') === 'public, max-age=31536000, immutable' &&
          r.headers.get('content-encoding') === 'br' &&
          body.startsWith('console.log'),
        [...r.headers],
      )
    },
  ],
  [
    'dotfiles and traversal refused',
    async (b) => {
      const a = await fetch(`${b}/.secret`)
      const c = await fetch(`${b}/%2e%2e/%2e%2e/etc/passwd`)
      return ok(a.status === 404 && c.status === 404, [a.status, c.status])
    },
  ],
  [
    '/.well-known/ served, a dotfile in it refused',
    async (b) => {
      const open = await fetch(`${b}/.well-known/security.txt`)
      const inside = await fetch(`${b}/.well-known/.secret`)
      return ok(open.status === 200 && inside.status === 404, [open.status, inside.status])
    },
  ],
  [
    'TRACE → 405, a lowercase method is refused, also when a proxy names another address',
    async (b) => {
      const seen: string[] = []
      for (const lines of [[], ['X-Forwarded-Proto: https']])
        for (const method of ['TRACE', 'get'])
          seen.push((await rawAsk(b, `${method} /echo`, ...lines)).split(' ')[1] ?? '')
      // Node's parser knows no `get` (400); the others say 501.
      return ok(/^405,(400|501),405,(400|501)$/.test(String(seen)), seen)
    },
  ],
  [
    'POST body reaches the app',
    async (b) => {
      const j = await (await fetch(`${b}/echo`, { method: 'POST', body: 'hi' })).json()
      return ok(j.method === 'POST' && j.body === 'hi', JSON.stringify(j))
    },
  ],
  [
    'declared oversize body → 413',
    async (b) => {
      const r = await fetch(`${b}/echo`, { method: 'POST', body: 'x'.repeat(2000) })
      return ok(r.status === 413, r.status)
    },
  ],
  [
    'streamed oversize body → 413',
    async (b) => {
      const body = new ReadableStream({
        start(c) {
          for (let i = 0; i < 5; i++) c.enqueue(new Uint8Array(400))
          c.close()
        },
      })
      const r = await fetch(`${b}/echo`, { method: 'POST', body, duplex: 'half' } as RequestInit)
      return ok(r.status === 413, r.status)
    },
  ],
  [
    'streams arrive chunk by chunk',
    async (b) => {
      const r = await fetch(`${b}/stream`)
      const reader = (r.body as ReadableStream<Uint8Array>).getReader()
      const t0 = performance.now()
      const first = new TextDecoder().decode((await reader.read()).value)
      const firstAt = performance.now() - t0
      let rest = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        rest += new TextDecoder().decode(value)
      }
      const all = first + rest
      return ok(all === 'chunk0\nchunk1\nchunk2\n' && firstAt < 150, [JSON.stringify(all), firstAt])
    },
  ],
  [
    'compressed stream decodes',
    async (b) => {
      const r = await fetch(`${b}/stream`, { headers: { 'accept-encoding': 'gzip' } })
      return ok(
        r.headers.get('content-encoding') === 'gzip' &&
          (await r.text()) === 'chunk0\nchunk1\nchunk2\n',
        [...r.headers],
      )
    },
  ],
  [
    'brotli + vary on text',
    async (b) => {
      const r = await fetch(`${b}/big`, {
        headers: { 'accept-encoding': 'br' },
        decompress: false,
      } as RequestInit)
      const text = brotliDecompressSync(Buffer.from(await r.arrayBuffer())).toString()
      return ok(
        r.headers.get('content-encoding') === 'br' &&
          r.headers.get('vary') === 'accept-encoding' &&
          text === 'a'.repeat(4000),
        [...r.headers],
      )
    },
  ],
  [
    'client preferences and no-transform on backend responses',
    async (b) => {
      const expected = 'a'.repeat(4000)
      const probes: [string, string | null, string][] = [
        ['br;q=0.2, gzip', 'gzip', ''],
        ['br, gzip;q=0.8', 'br', ''],
        ['br;Q=0, gzip;q=0', null, ''],
        ['gzip, br', null, 'max-age=0, No-Transform'],
      ]
      for (const [accept, encoding, cache] of probes) {
        const init = {
          headers: { 'accept-encoding': accept, 'cache-control': cache },
          decompress: false,
        }
        const r = await fetch(`${b}/big`, init)
        const raw = Buffer.from(await r.arrayBuffer())
        if (r.headers.get('content-encoding') !== encoding) return ok(false, [accept, ...r.headers])
        const decoded =
          encoding === 'gzip'
            ? gunzipSync(raw)
            : encoding === 'br'
              ? brotliDecompressSync(raw)
              : raw
        if (decoded.toString() !== expected) return ok(false, [accept, raw.length])
      }
      return ok(true, [])
    },
  ],
  [
    'no accept-encoding → identity',
    async (b) => {
      const r = await fetch(`${b}/big`, { headers: { 'accept-encoding': 'identity' } })
      return ok(!r.headers.get('content-encoding') && (await r.text()).length === 4000, [
        ...r.headers,
      ])
    },
  ],
  [
    'several Set-Cookie headers',
    async (b) => {
      const r = await fetch(`${b}/cookies`)
      return ok(
        JSON.stringify(r.headers.getSetCookie()) === '["a=1","b=2"]',
        r.headers.getSetCookie(),
      )
    },
  ],
  [
    'health endpoint',
    async (b) => {
      const r = await fetch(`${b}/_fyrqo/health`)
      return ok(
        r.status === 200 &&
          (await r.text()) === '{"status":"ok"}' &&
          r.headers.get('cache-control') === 'no-store',
        r.status,
      )
    },
  ],
  [
    'request id generated',
    async (b) =>
      ok(UUID.test((await fetch(`${b}/file.txt`)).headers.get('x-request-id') ?? ''), 'no uuid'),
  ],
  [
    'request id reused from a trusted proxy',
    async (b) => {
      const r = await fetch(`${b}/file.txt`, { headers: { 'x-request-id': 'abc-123' } })
      return ok(r.headers.get('x-request-id') === 'abc-123', r.headers.get('x-request-id'))
    },
  ],
  [
    'forwarded proto/host/for',
    async (b) => {
      const j = await (
        await fetch(`${b}/whoami`, {
          headers: {
            'x-forwarded-for': '6.6.6.6, 9.9.9.9',
            'x-forwarded-proto': 'https',
            'x-forwarded-host': 'app.example',
          },
        })
      ).json()
      return ok(j.url === 'https://app.example/whoami' && j.ip === '9.9.9.9', JSON.stringify(j))
    },
  ],
  [
    "the proxy's element of X-Forwarded-For: its address past any byte, or none",
    async (b) => {
      const named = await rawGet(b, '/whoami', 'X-Forwarded-For: caf\xe9, 203.0.113.7')
      const unknown = await rawGet(b, '/whoami', 'X-Forwarded-For: 203.0.113.7, unknown')
      return ok(named.includes('"ip":"203.0.113.7"') && unknown.includes('"ip":null'), [
        named,
        unknown,
      ])
    },
  ],
  [
    '--include reaches the app as an env binding',
    async (b) => {
      const j = await (await fetch(`${b}/env`)).json()
      return ok(j.include === '/', JSON.stringify(j))
    },
  ],
  [
    "the app's route labels the metrics and never reaches the client",
    async (b) => {
      const r = await fetch(`${b}/routed`)
      await r.text()
      const text = await (await fetch(`${b}/_fyrqo/metrics`)).text()
      return ok(
        r.headers.get('x-fyrqo-route') === null &&
          text.includes('fyrqo_requests_total{method="GET",route="/items/[id]",status="200"}'),
        [...r.headers, text.split('\n').filter((l) => l.startsWith('fyrqo_requests_total'))],
      )
    },
  ],
  [
    'log lines nobody reads are lost and counted',
    async (b) => {
      const lost = async (): Promise<number> => {
        const text = await (await fetch(`${b}/_fyrqo/metrics`)).text()
        return Number(/^fyrqo_log_lines_lost_total (\d+)$/m.exec(text)?.[1])
      }
      const before = await lost()
      for (let i = 0; i < 5; i++) await (await fetch(`${b}/routed`)).text()
      const after = await lost()
      return ok(before > 0 && after >= before + 5, `${before} lost, then ${after}`)
    },
  ],
  [
    "Server-Timing only with the profile token: the app's phases and the total",
    async (b) => {
      const without = await fetch(`${b}/routed`)
      const auth = { authorization: `Bearer ${PROFILE_TOKEN}` }
      const timed = await fetch(`${b}/routed`, { headers: auth })
      await Promise.all([without.text(), timed.text()])
      const names = (timed.headers.get('server-timing') ?? '')
        .split(',')
        .map((e) => e.split(';')[0]?.trim())
      return ok(
        without.headers.get('server-timing') === null &&
          timed.headers.get('x-fyrqo-timing') === null &&
          names.join() === 'handler,total',
        [...timed.headers],
      )
    },
  ],
  [
    'app errors → 500',
    async (b) => {
      const r = await fetch(`${b}/panic`)
      return ok(r.status === 500 && (await r.text()) === 'Internal Server Error', r.status)
    },
  ],
  [
    'a visitor who leaves does not stop a write half-way',
    async (b) => {
      const socket = connect(Number(new URL(b).port), '127.0.0.1')
      socket.on('error', () => {})
      socket.write('POST /order HTTP/1.1\r\nHost: internal\r\nContent-Length: 0\r\n\r\n')
      await Bun.sleep(100)
      socket.destroy()
      let seen = ''
      for (let i = 0; i < 40 && !seen.includes('"second":1'); i++) {
        await Bun.sleep(50)
        seen = await (await fetch(`${b}/orders`)).text()
      }
      return ok(Bun.deepEquals(JSON.parse(seen), { first: 1, second: 1 }), seen)
    },
  ],
  [
    'concurrent requests',
    async (b) => {
      const all = await Promise.all(
        Array.from({ length: 50 }, () => fetch(`${b}/file.txt`).then((r) => r.text())),
      )
      return ok(
        all.every((t) => t === '0123456789'),
        'mismatch',
      )
    },
  ],
]

/** Starts a server and waits for its `ready <port>`. `terminal`: at a terminal of its own, which Ctrl+C is typed at. */
async function launch(name: string, cmd: string[], terminal = false, options = {}) {
  const args = [...cmd, '--port', '0', '--include', '/']
  const env = {
    ...process.env,
    CONFORMANCE_STATIC: site,
    CONFORMANCE_OPTIONS: JSON.stringify(options),
    OTEL_EXPORTER_OTLP_ENDPOINT: collector.url.href,
  }
  const text = new TextDecoder()
  const ready = Promise.withResolvers<number>()
  let out = ''
  const read = (chunk: Uint8Array): boolean => {
    out += text.decode(chunk)
    const port = /ready (\d+)\s/.exec(out)?.[1]
    if (port) ready.resolve(Number(port))
    return port !== undefined
  }
  const proc = terminal
    ? Bun.spawn(args, { env, terminal: { data: (_, chunk) => read(chunk) } })
    : Bun.spawn(args, { env, stdout: 'pipe', stderr: 'ignore' })
  if (proc.stdout instanceof ReadableStream)
    void (async (stdout) => {
      // Nobody reads the server's log once it is ready: that changes no answer.
      for await (const chunk of stdout) if (read(chunk)) break
    })(proc.stdout)
  void proc.exited.then((code) => ready.reject(new Error(`${name} exited with ${code}: ${out}`)))
  const late = setTimeout(() => ready.reject(new Error(`${name} did not start: ${out}`)), 120_000)
  const port = await ready.promise.finally(() => clearTimeout(late))
  return { proc, port, base: `http://127.0.0.1:${port}` }
}

/** Signals come again and again (a service manager, then a supervisor) while a request is in flight. */
async function drains(proc: Bun.Subprocess, base: string): Promise<true | string> {
  const pending = fetch(`${base}/slow`).then((r) => r.text(), String)
  await Bun.sleep(100)
  for (const signal of ['SIGTERM', 'SIGTERM', 'SIGINT', 'SIGINT'] as const) {
    proc.kill(signal)
    await Bun.sleep(50)
  }
  const [text, code] = await Promise.all([pending, proc.exited])
  return ok(text === 'done' && code === 0, `${text} exit ${code}`)
}

/** The 503 of a full server, without what differs from one answer to the next. */
const BUSY = [
  'HTTP/1.1 503 Service Unavailable',
  'cache-control: no-store',
  'content-type: application/problem+json',
  'retry-after: 1',
  '{"type":"about:blank","title":"Service Unavailable","status":503,"detail":"Service Unavailable","message":"Service Unavailable"}',
]
const missing = (answer: string): string[] =>
  BUSY.filter((part) => !answer.toLowerCase().includes(part.toLowerCase()))

/** `server.limits.requests` and `limits.connections` (RFC 0045): the same refusal, and health checks at once. */
async function limits(name: string, cmd: string[]): Promise<true | string> {
  const options = { limits: { requests: 2, connections: 4 }, queue: 1 }
  const { proc, port, base } = await launch(name, cmd, false, options)
  const sockets: ReturnType<typeof connect>[] = []
  try {
    // Two run, one waits, one is refused.
    const slow = Array.from({ length: 4 }, () => rawGet(base, '/slow'))
    await Bun.sleep(150)
    const healthy = await rawGet(base, '/_fyrqo/health')
    if (!healthy.includes('200 OK')) return `health while all is full: ${healthy}`
    const answers = await Promise.all(slow)
    const refused = answers.filter((answer) => !answer.includes('200 OK'))
    if (refused.length !== 1 || missing(refused[0] ?? '').length > 0)
      return `of four: ${JSON.stringify(refused)}`
    // Bun and Deno do not tell of their connections.
    if (name !== 'node' && name !== 'rust') return true
    const closed: number[] = []
    const upgrade = [
      'GET /_fyrqo/ch/echo HTTP/1.1\r\nHost: internal\r\nConnection: Upgrade\r\nUpgrade: websocket',
      'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n',
    ].join('\r\n')
    // The first is idle once the time for its first request is over, four WebSockets are not.
    for (const [i, head] of ['', upgrade, upgrade, upgrade, upgrade].entries()) {
      const socket = connect(port, '127.0.0.1')
      sockets.push(socket)
      socket.on('close', () => closed.push(i))
      socket.on('error', () => {})
      socket.resume()
      if (head) socket.write(head)
      await Bun.sleep(head ? 100 : CONNECTION_FIRST + 100)
    }
    if (closed.join() !== '0') return `closed: ${closed.join()}, not the idle one`
    const busy = await rawGet(base, '/cookies')
    if (missing(busy).length > 0) return `without: ${missing(busy).join()}: ${busy}`
    const ready = await rawGet(base, '/_fyrqo/ready')
    return ok(ready.includes('200 OK') && closed.length === 1, `ready: ${ready}, closed: ${closed}`)
  } finally {
    for (const socket of sockets) socket.destroy()
    proc.kill('SIGKILL')
  }
}

/** At a terminal the first Ctrl+C lets what is in flight finish, the second ends the server at once. */
async function interrupted(name: string, cmd: string[]): Promise<true | string> {
  const { proc, port, base } = await launch(name, cmd, true)
  try {
    // A request that waits for the rest of its body.
    const open = await Bun.connect({ hostname: '127.0.0.1', port, socket: { data() {} } })
    open.write('POST /echo HTTP/1.1\r\nHost: localhost\r\nContent-Length: 9\r\n\r\nabc')
    const pending = fetch(`${base}/slow`).then((r) => r.text(), String)
    await Bun.sleep(100)
    proc.terminal?.write('\x03')
    const text = await pending
    await Bun.sleep(600)
    if (proc.exitCode !== null) return 'the first Ctrl+C ended it'
    const pressed = performance.now()
    proc.terminal?.write('\x03')
    const code = await proc.exited
    const took = Math.round(performance.now() - pressed)
    return ok(
      text === 'done' && code === 130 && took < 1000,
      `${text} exit ${code} after ${took} ms`,
    )
  } finally {
    proc.kill('SIGKILL')
  }
}

async function run(name: string): Promise<boolean> {
  console.log(`\n== ${name}`)
  const cmd = await servers[name]?.()
  if (!cmd) throw new Error(`unknown server ${name}`)
  asked = 0
  const { proc, base } = await launch(name, cmd)
  const all: Check[] = [
    ...checks,
    ['signals, again and again, drain in-flight requests', () => drains(proc, base)],
    [
      'a busy collector is asked once, and once more at the stop',
      async () => ok(asked === 2, `${asked} times`),
    ],
    ['a second Ctrl+C at a terminal ends it at once', () => interrupted(name, cmd)],
    ['limits: who waits, who is refused, who makes room', () => limits(name, cmd)],
  ]
  let failed = 0
  try {
    for (const [label, check] of all) {
      let result: true | string
      try {
        result = await check(base)
      } catch (e) {
        result = String(e)
      }
      if (result === true) console.log(`✓ ${label}`)
      else {
        failed++
        console.log(`✗ ${label}  — ${result}`)
      }
    }
  } finally {
    proc.kill('SIGKILL')
  }
  console.log(failed ? `${failed} FAILED` : 'ALL PASS')
  return failed === 0
}

const wanted = process.argv.slice(2)
const names = wanted.length ? wanted : Object.keys(servers)
const failed: string[] = []
for (const n of names) if (!(await run(n))) failed.push(n)
await collector.stop(true)
if (failed.length) {
  console.log(`\nFAILED: ${failed.join(', ')}`)
  process.exit(1)
}
console.log('\nall servers conform')
