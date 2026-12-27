import { describe, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PageModule } from '#router'
import { serveBun } from '../../src/serve/hosts/bun.ts'
import { serveNode } from '../../src/serve/hosts/node.ts'
import { serve } from '../../src/serve/index.ts'
import { type App, createHandler, serverLifecycle } from '../../src/server/index.ts'

/** Settled when the app's endless stream is cancelled: the host let go of a body the client stopped reading. */
let cancelled = Promise.withResolvers<void>()

const dir = mkdtempSync(join(tmpdir(), 'fyrqo-hosts-'))
writeFileSync(join(dir, 'file.txt'), '0123456789')

const app = async (request: Request): Promise<Response> => {
  const url = new URL(request.url)
  if (request.headers.get('x-echo') === 'url') return new Response(request.url)
  if (url.pathname === '/stream') {
    let i = 0
    return new Response(
      new ReadableStream({
        async pull(c) {
          await Bun.sleep(20)
          c.enqueue(new TextEncoder().encode(`chunk${i}\n`))
          if (++i === 3) c.close()
        },
      }),
      { headers: { 'content-type': 'text/plain', 'x-accel-buffering': 'no' } },
    )
  }
  if (url.pathname === '/endless') {
    let i = 0
    return new Response(
      new ReadableStream({
        async pull(c) {
          await Bun.sleep(20)
          c.enqueue(new TextEncoder().encode(`chunk${i++}\n`))
        },
        cancel() {
          cancelled.resolve()
        },
      }),
      // As a streamed page is: sent as it is made, not gathered to be compressed whole.
      { headers: { 'content-type': 'text/html', 'x-accel-buffering': 'no' } },
    )
  }
  if (url.pathname === '/slow') {
    await Bun.sleep(150)
    return new Response('done')
  }
  if (url.pathname === '/cookies') {
    const h = new Headers()
    h.append('set-cookie', 'a=1')
    h.append('set-cookie', 'b=2')
    return new Response('c', { headers: h })
  }
  return Response.json({ method: request.method, body: request.body ? await request.text() : null })
}

for (const [name, start] of [
  [
    'bun',
    async () =>
      serveBun(app, { port: 0, host: '127.0.0.1', static: { dir }, shutdown: { signals: false } }),
  ],
  [
    'node:http',
    () =>
      serveNode(app, {
        port: 0,
        host: '127.0.0.1',
        static: { dir },
        shutdown: { signals: false, timeout: 2000 },
      }),
  ],
] as const) {
  describe(`host: ${name}`, () => {
    test('static, app, POST bodies, ranges, multiple cookies', async () => {
      const s = await start()
      try {
        const base = `http://127.0.0.1:${s.port}`
        expect(await (await fetch(`${base}/file.txt`)).text()).toBe('0123456789')
        expect(
          await (await fetch(`${base}/file.txt`, { headers: { range: 'bytes=3-4' } })).text(),
        ).toBe('34')
        expect(await (await fetch(`${base}/x`, { method: 'POST', body: 'hi' })).json()).toEqual({
          method: 'POST',
          body: 'hi',
        })
        const cookies = await fetch(`${base}/cookies`)
        expect(cookies.headers.getSetCookie()).toEqual(['a=1', 'b=2'])
        const head = await fetch(`${base}/file.txt`, { method: 'HEAD' })
        expect(head.headers.get('content-length')).toBe('10')
      } finally {
        await s.stop()
      }
    })
    test('streams arrive chunk by chunk', async () => {
      const s = await start()
      try {
        const res = await fetch(`http://127.0.0.1:${s.port}/stream`)
        const reader = (res.body as ReadableStream<Uint8Array>).getReader()
        const first = await reader.read()
        expect(new TextDecoder().decode(first.value)).toBe('chunk0\n')
        let rest = ''
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          rest += new TextDecoder().decode(value)
        }
        expect(rest).toBe('chunk1\nchunk2\n')
      } finally {
        await s.stop()
      }
    })
    test('the request target is only ever a path on the Host; a bad Host is a 400', async () => {
      const s = await start()
      try {
        const get = (target: string, host: string): Promise<{ status: number; body: string }> =>
          raw(s.port, `GET ${target} HTTP/1.1\r\nHost: ${host}\r\nX-Echo: url\r\n`)
        expect((await get('//evil.example/a', 'victim.example')).body).toBe(
          'http://victim.example//evil.example/a',
        )
        expect((await get('http://other.example/p?q=1', 'victim.example')).body).toBe(
          'http://victim.example/p?q=1',
        )
        for (const host of ['x/admin?', '[::1]/admin?', 'a@b'])
          expect((await get('/public', host)).status).toBe(400)
        // RFC 9112 §3.2: one `Host` line.
        expect((await get('/public', 'a.example\r\nHost: b.example')).status).toBe(400)
      } finally {
        await s.stop()
      }
    })
    test('a client that leaves mid-stream cancels the body: nothing is held for it', async () => {
      const s = await start()
      cancelled = Promise.withResolvers<void>()
      try {
        const abort = new AbortController()
        const res = await fetch(`http://127.0.0.1:${s.port}/endless`, { signal: abort.signal })
        await (res.body as ReadableStream<Uint8Array>).getReader().read()
        abort.abort()
        const gone = await Promise.race([
          cancelled.promise.then(() => true),
          Bun.sleep(1000).then(() => false),
        ])
        expect(gone).toBe(true)
      } finally {
        await s.stop()
      }
    })
    test('graceful stop lets the in-flight request finish', async () => {
      const s = await start()
      const pending = fetch(`http://127.0.0.1:${s.port}/slow`).then((r) => r.text())
      await Bun.sleep(30)
      await s.stop()
      expect(await pending).toBe('done')
    })
  })
}

/** One HTTP/1.1 request over a raw socket (fetch would normalize the target). */
function raw(
  port: number,
  head: string,
  body = '',
): Promise<{ status: number; body: string; head: string }> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () =>
      socket.write(`${head}Content-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`),
    )
    let out = ''
    socket.on('data', (d) => (out += d))
    socket.on('error', reject)
    socket.on('end', () => {
      const at = out.indexOf('\r\n\r\n')
      const head = out.slice(0, at)
      let rest = out.slice(at + 4)
      // Chunked bodies (node:http): drop the chunk sizes.
      if (/transfer-encoding: chunked/i.test(head))
        rest = rest.replace(/(?:^|\r\n)[\da-f]+\r\n/gi, '').replace(/\r\n$/, '')
      resolve({ status: Number(head.split(' ')[1]), body: rest, head })
    })
  })
}

test('node:http: a `//host/` target can neither pass the cross-site check nor redirect off-site', async () => {
  let ran = 0
  const page: PageModule = {
    action: () => {
      ran++
      return { ok: true }
    },
    default: () => 'transfer',
  }
  const routed: App = {
    // A catch-all, so the path matches and only the cross-site check can stop the action.
    routes: [{ id: '/[...rest]', pattern: '/[...rest]', page, layouts: [] }],
    manifest: { islands: {}, loader: '' },
  }
  const handler = createHandler(routed)
  const s = await serveNode(handler, { port: 0, host: '127.0.0.1', shutdown: { signals: false } })
  try {
    const post = await raw(
      s.port,
      'POST //evil.example/transfer HTTP/1.1\r\nHost: victim.example\r\nOrigin: http://evil.example\r\nContent-Type: application/x-www-form-urlencoded\r\n',
      'a=1',
    )
    expect(post.status).toBe(403)
    expect(ran).toBe(0)
    const slash = await raw(s.port, 'GET //evil.example/a/ HTTP/1.1\r\nHost: victim.example\r\n')
    expect(slash.status).toBe(308)
    expect(/^location: (.*)$/im.exec(slash.head)?.[1]).toBe('/evil.example/a')
  } finally {
    await s.stop()
  }
})

test.each([
  ['bun', serveBun],
  ['node:http', serveNode],
] as const)(
  '%s: a body over the limit gets the 413 that says so, by whatever length',
  async (_, start) => {
    const s = await start(app, {
      port: 0,
      host: '127.0.0.1',
      limits: { bodyBytes: 1000 },
      shutdown: { signals: false, timeout: 200 },
    })
    try {
      const upload = async (size: number, declared: boolean) => {
        const body = 'x'.repeat(size)
        const answer = await fetch(`http://127.0.0.1:${s.port}/x`, {
          method: 'POST',
          body: declared ? body : new Blob([body]).stream(),
        })
        return [answer.status, answer.headers.get('content-type'), await answer.text()]
      }
      const says = 'Request body is larger than 1000 bytes'
      const body = `{"type":"about:blank","title":"Content Too Large","status":413,"detail":"${says}","message":"${says}"}`
      const refused = [413, 'application/problem+json', body]
      for (const declared of [true, false]) {
        expect((await upload(1000, declared))[0]).toBe(200)
        expect(await upload(1001, declared)).toEqual(refused)
        expect(await upload(500_000, declared)).toEqual(refused)
      }
    } finally {
      await s.stop()
    }
  },
)

test('serve() picks the host it runs on', async () => {
  const s = await serve(app, { port: 0, host: '127.0.0.1', shutdown: { signals: false } }, [
    '--include',
    '/',
  ])
  try {
    expect(s.url.port).toBe(String(s.port))
    expect((await fetch(s.url)).status).toBe(200)
  } finally {
    await s.stop()
  }
})

/** A port nothing listens on now: the test reaches a server before `host()` tells it where it listens. */
async function freePort(): Promise<number> {
  const probe = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('') })
  const port = probe.port ?? 0
  await probe.stop(true)
  return port
}

describe('onStart and onStop on the hosts (RFC 0031 §5)', () => {
  const lifecycleApp = (seen: string[], options: { fail?: boolean; gate?: Promise<void> } = {}) =>
    createHandler({
      routes: [
        { id: '/', pattern: '/', layouts: [], endpoint: { GET: () => new Response(seen.join()) } },
      ],
      manifest: { islands: {}, loader: '' },
      lifecycle: serverLifecycle,
      hooks: {
        onStart: async ({ env }) => {
          seen.push(`start ${typeof env}`)
          await options.gate
          if (options.fail) throw new Error('no database')
          seen.push('started')
        },
        onStop: () => void seen.push('stop'),
      },
    })
  const listening = { host: '127.0.0.1', workers: 1, shutdown: { signals: false as const } }

  for (const [name, host] of [
    ['bun', serveBun],
    ['node', serveNode],
  ] as const) {
    test(`${name}: onStart once every listener is open; a request meanwhile waits for it`, async () => {
      const seen: string[] = []
      const gate = Promise.withResolvers<void>()
      const [port, adminPort] = [await freePort(), await freePort()]
      const starting = host(lifecycleApp(seen, { gate: gate.promise }), {
        ...listening,
        port,
        admin: { port: adminPort },
        health: true,
      })
      while (seen.length === 0) await Bun.sleep(5)
      // onStart runs: the public and admin listeners are open, readiness says `starting`.
      const ready = await fetch(`http://127.0.0.1:${adminPort}/_fyrqo/ready`)
      expect(ready.status).toBe(503)
      expect(await ready.json()).toEqual({ status: 'starting' })
      const early = fetch(`http://127.0.0.1:${port}/`).then((r) => r.text())
      await Bun.sleep(20)
      gate.resolve()
      const s = await starting
      // The request that came during onStart was answered after it.
      expect(await early).toBe('start object,started')
      expect((await fetch(`http://127.0.0.1:${adminPort}/_fyrqo/ready`)).status).toBe(200)
      await s.stop()
      expect(seen).toEqual(['start object', 'started', 'stop'])
    })

    test(`${name}: a failed onStart closes the listeners and stops the start`, async () => {
      const port = await freePort()
      await expect(
        host(lifecycleApp([], { fail: true }), {
          ...listening,
          port,
          admin: { port: await freePort() },
        }),
      ).rejects.toThrow('onStart of src/hooks.ts failed: no database')
      // The port is free again: nothing stays running.
      const again = Bun.serve({ port, hostname: '127.0.0.1', fetch: () => new Response('') })
      await again.stop(true)
    })
  }
})
