/**
 * RFC 0031 §9: a client that goes away mid-request aborts the handler's signal (`ctx.request.signal`), and the
 * outbound `fetch` made with it, on every TS host. A real socket is closed while the handler waits on an upstream
 * that never answers; the upstream sees its call aborted, and the handler sees its signal abort.
 *
 * That abort is not an error of the app's: it reaches neither `handleError` nor the error log. An error the handler
 * throws after the client left, other than the abort, is reported as any other.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serveBun } from '../../src/serve/hosts/bun.ts'
import { serveNode } from '../../src/serve/hosts/node.ts'
import type { Running } from '../../src/serve/shutdown.ts'
import type { ServeOptions } from '../../src/serve/types.ts'
import type { createHandler } from '../../src/server/index.ts'

type Resolvers = ReturnType<typeof Promise.withResolvers<void>>

/** What the upstream saw, by call id: started, and aborted (the outbound call), and the handler's own abort. */
const seen = new Map<
  string,
  {
    started: Resolvers
    aborted: Resolvers
    handler: Resolvers
    /** `handleError` was called: with the error's message. */
    reported: ReturnType<typeof Promise.withResolvers<string>>
    reports: string[]
  }
>()
/** The app's `console.error` lines, in order. */
const logged: string[] = []
const of = (id: string) => {
  let s = seen.get(id)
  if (!s) {
    s = {
      started: Promise.withResolvers(),
      aborted: Promise.withResolvers(),
      handler: Promise.withResolvers(),
      reported: Promise.withResolvers<string>(),
      reports: [],
    }
    seen.set(id, s)
  }
  return s
}

let upstream: ReturnType<typeof Bun.serve>
beforeAll(() => {
  upstream = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(request) {
      const url = new URL(request.url)
      const id = url.searchParams.get('id') ?? ''
      // The handler says its own signal aborted.
      if (url.pathname === '/handler-aborted') {
        of(id).handler.resolve()
        return new Response('ok')
      }
      const message = url.searchParams.get('m') ?? ''
      if (url.pathname === '/reported') {
        of(id).reports.push(message)
        of(id).reported.resolve(message)
        return new Response('ok')
      }
      if (url.pathname === '/logged') {
        logged.push(message)
        return new Response('ok')
      }
      request.signal.addEventListener('abort', () => of(id).aborted.resolve())
      of(id).started.resolve()
      // Never answers: only an abort ends the call.
      return new Promise<Response>(() => {})
    },
  })
})
/** The app replaces it, in this process too. */
const consoleError = console.error
afterAll(() => {
  console.error = consoleError
  return upstream.stop(true)
})

/** The app's module text, the same in this process and in a spawned Node: one endpoint calling the upstream. */
const appSource = (src: string, up: string) => `
import { createHandler } from ${JSON.stringify(join(src, 'server', 'index.ts'))}
import { fetch as outbound } from ${JSON.stringify(join(src, 'server', 'outbound.ts'))}
const wait = async (ctx) => {
  const id = ctx.url.searchParams.get('id')
  ctx.request.signal.addEventListener('abort', () => {
    void globalThis.fetch(${JSON.stringify(up)} + '/handler-aborted?id=' + id)
  })
  if (ctx.request.body) await ctx.request.text()
  return outbound(${JSON.stringify(up)} + '/hang?id=' + id, { signal: ctx.request.signal })
}
// After the client left, the handler fails on its own: that error is the app's.
const boom = async (ctx) => {
  const id = ctx.url.searchParams.get('id')
  try {
    await outbound(${JSON.stringify(up)} + '/hang?id=' + id, { signal: ctx.request.signal })
  } catch {}
  throw new Error('failed after the disconnect ' + id)
}
const tell = (path, id, m) =>
  void globalThis.fetch(${JSON.stringify(up)} + path + '?id=' + id + '&m=' + encodeURIComponent(m)).catch(() => {})
const error = console.error
console.error = (...args) => {
  tell('/logged', '', args.map((a) => (a instanceof Error ? a.name + ': ' + a.message : String(a))).join(' '))
  error(...args)
}
export const app = createHandler({
  routes: [
    { id: '/wait', pattern: '/wait', layouts: [], endpoint: { GET: wait, POST: wait } },
    { id: '/boom', pattern: '/boom', layouts: [], endpoint: { GET: boom } },
  ],
  manifest: { islands: {}, entry: '', css: [] },
  hooks: {
    handleError: ({ error, ctx }) => tell('/reported', ctx.url.searchParams.get('id'), String(error?.message ?? error)),
  },
})
`

const SRC = join(import.meta.dir, '..', '..', 'src')
const work = mkdtempSync(join(tmpdir(), 'fyrqo-disconnect-'))
afterAll(() => rmSync(work, { recursive: true, force: true }))

async function inProcessApp(): Promise<ReturnType<typeof createHandler>> {
  const file = join(work, `app-${crypto.randomUUID()}.ts`)
  writeFileSync(file, appSource(SRC, `http://127.0.0.1:${upstream.port}`))
  return (await import(file)).app
}

const OPTS: ServeOptions = {
  port: 0,
  host: '127.0.0.1',
  trustProxy: true,
  forwardedHost: true,
  shutdown: { signals: false, timeout: 200 },
}

/** Real Node, running the app bundled as the node adapter ships it; resolves with the port it listens on. */
async function realNode(): Promise<Running & { kill(): void }> {
  const file = join(work, 'node-main.ts')
  writeFileSync(
    file,
    `${appSource(SRC, `http://127.0.0.1:${upstream.port}`)}
import { serveNode } from ${JSON.stringify(join(SRC, 'serve', 'hosts', 'node.ts'))}
const running = await serveNode(app, ${JSON.stringify(OPTS)})
console.log('PORT ' + running.port)
`,
  )
  const built = await Bun.build({
    entrypoints: [file],
    outdir: work,
    target: 'node',
    naming: 'node-main.mjs',
  })
  expect(built.success).toBe(true)
  const proc = Bun.spawn([Bun.which('node') ?? 'node', join(work, 'node-main.mjs')], {
    stdout: 'pipe',
    stderr: 'inherit',
  })
  const reader = proc.stdout.getReader()
  let out = ''
  while (!/PORT (\d+)/.test(out)) {
    const { value, done } = await reader.read()
    if (done) throw new Error(`node exited: ${out}`)
    out += new TextDecoder().decode(value)
  }
  const port = Number(/PORT (\d+)/.exec(out)?.[1])
  return {
    port,
    url: new URL(`http://127.0.0.1:${port}/`),
    stop: async () => {},
    kill: () => proc.kill(),
  }
}

/** Sends a request on a raw socket, waits until the upstream has the outbound call, then closes the socket. */
async function disconnectMidHandler(
  port: number,
  request: (id: string) => string,
): Promise<string> {
  const id = crypto.randomUUID()
  const socket = connect(port, '127.0.0.1')
  socket.on('error', () => {})
  socket.write(request(id))
  await of(id).started.promise
  socket.destroy()
  return id
}

const within = <T>(p: Promise<T>, ms = 3000): Promise<T | 'timed out'> =>
  Promise.race([p, Bun.sleep(ms).then(() => 'timed out' as const)])

const REQUESTS: Record<string, (id: string) => string> = {
  GET: (id) => `GET /wait?id=${id} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`,
  // The server reads the body through its size count (a copy of the request): the signal must follow it.
  'POST with a body': (id) =>
    `POST /wait?id=${id} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: text/plain\r\nContent-Length: 5\r\n\r\nhello`,
  // A forwarded host makes the server copy the request with another URL: the signal must follow that too.
  'through a proxy': (id) =>
    `GET /wait?id=${id} HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Forwarded-Host: example.com\r\n\r\n`,
}

const HOSTS: [string, () => Promise<Running & { kill?(): void }>][] = [
  ['bun', async () => serveBun(await inProcessApp(), OPTS)],
  ['node:http on Bun', async () => serveNode(await inProcessApp(), OPTS)],
]
if (Bun.which('node')) HOSTS.push(['node', realNode])

for (const [name, start] of HOSTS)
  describe(`host: ${name}`, () => {
    let running: Running & { kill?(): void }
    beforeAll(async () => {
      running = await start()
    })
    afterAll(async () => {
      running.kill?.()
      await running.stop()
    })
    for (const [what, request] of Object.entries(REQUESTS))
      test(`${what}: a client that disconnects aborts ctx.request.signal and the outbound call made with it`, async () => {
        const id = await disconnectMidHandler(running.port, request)
        expect(await within(of(id).aborted.promise)).toBeUndefined()
        expect(await within(of(id).handler.promise)).toBeUndefined()
      })
    test('the abort is not an error of the app: no handleError, nothing in the error log', async () => {
      logged.length = 0
      const id = await disconnectMidHandler(running.port, REQUESTS.GET ?? String)
      expect(await within(of(id).aborted.promise)).toBeUndefined()
      // The handler's call rejects with the abort, and the server is past it: a report would be on its way.
      expect(await within(of(id).reported.promise, 500)).toBe('timed out')
      expect(of(id).reports).toEqual([])
      expect(logged.filter((l) => l.includes('/wait'))).toEqual([])
    })
    test('an error the handler throws after the client left is still reported', async () => {
      logged.length = 0
      const id = await disconnectMidHandler(
        running.port,
        (id) => `GET /boom?id=${id} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`,
      )
      expect(await within(of(id).reported.promise)).toBe(`failed after the disconnect ${id}`)
      await Bun.sleep(50)
      expect(logged.some((l) => l.includes(`failed after the disconnect ${id}`))).toBe(true)
    })
  })
