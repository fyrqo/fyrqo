import { describe, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serveBun } from '../../src/serve/hosts/bun.ts'
import { serveNode } from '../../src/serve/hosts/node.ts'
import { serve } from '../../src/serve/index.ts'

const dir = mkdtempSync(join(tmpdir(), 'fyrqo-hosts-'))
writeFileSync(join(dir, 'file.txt'), '0123456789')

const app = async (request: Request): Promise<Response> => {
  const url = new URL(request.url)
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
    test('graceful stop lets the in-flight request finish', async () => {
      const s = await start()
      const pending = fetch(`http://127.0.0.1:${s.port}/slow`).then((r) => r.text())
      await Bun.sleep(30)
      await s.stop()
      expect(await pending).toBe('done')
    })
  })
}

test('serve() picks the host it runs on', async () => {
  const s = await serve(app, { port: 0, host: '127.0.0.1', shutdown: { signals: false } }, [
    '--mode',
    'api',
  ])
  try {
    expect(s.url.port).toBe(String(s.port))
    expect((await fetch(s.url)).status).toBe(200)
  } finally {
    await s.stop()
  }
})
