import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { compressor } from '../../src/serve/compress.ts'
import { createServer, serverWith } from '../../src/serve/server.ts'
import type { LogEntry, Platform, ServeOptions } from '../../src/serve/types.ts'

const dir = mkdtempSync(join(tmpdir(), 'fyrqo-server-'))
writeFileSync(join(dir, 'robots.txt'), 'User-agent: *')
afterAll(() => rmSync(dir, { recursive: true, force: true }))

interface ForwardedCase {
  name: string
  trust: boolean | number
  family?: 'x-forwarded' | 'forwarded'
  /** `server.forwardedHost`. */
  host?: boolean
  headers: [string, string][]
  ip: string | null
  url?: string
}

const echo = async (request: Request, p: Platform): Promise<Response> =>
  Response.json({
    url: request.url,
    ip: p.clientAddress,
    id: p.requestId,
    env: p.env,
    host: p.host,
    body: request.body ? await request.text() : null,
  })

describe('server pipeline', () => {
  test('static files first, then the app; WinterTC { fetch } apps get (request, env, ctx)', async () => {
    const s = createServer(
      { fetch: (r, env) => Response.json({ path: new URL(r.url).pathname, env }) },
      { static: { dir }, env: { FYRQO_MODE: 'api' } },
    )
    expect(await (await s.fetch(new Request('http://x/robots.txt'))).text()).toBe('User-agent: *')
    expect(await (await s.fetch(new Request('http://x/api'))).json()).toMatchObject({
      path: '/api',
      env: { FYRQO_MODE: 'api' },
    })
  })
  test('the platform has the client address, id and host', async () => {
    const s = createServer(echo, {}, { host: 'bun' })
    const body = await (
      await s.fetch(new Request('http://x/'), { remoteAddress: '1.2.3.4' })
    ).json()
    expect(body).toMatchObject({ ip: '1.2.3.4', host: 'bun', env: {} })
    expect(body.id).toBeUndefined()
  })
  test('a counted proxy supplies one family and the same hop for the address, host and protocol', async () => {
    const server = createServer(echo, { trustProxy: 1, forwardedHost: true })
    const res = await server.fetch(
      new Request('http://local/', {
        headers: {
          forwarded: 'for=192.0.2.1;host=other.example',
          'x-forwarded-for': '192.0.2.2, 192.0.2.3',
          'x-forwarded-host': 'first.example, last.example',
          'x-forwarded-proto': 'http, https',
        },
      }),
    )
    expect(await res.json()).toMatchObject({ url: 'https://last.example/', ip: '192.0.2.3' })
  })

  test('trustProxy: URL and client address from forwarded headers; ignored without it', async () => {
    const headers = { forwarded: 'for=9.9.9.9;proto=https;host=app.example' }
    const trusted = createServer(echo, { trustProxy: true, forwardedHeaders: 'forwarded' })
    const t = await (
      await trusted.fetch(new Request('http://internal:3000/p?q=1', { headers }), {
        remoteAddress: '10.0.0.1',
      })
    ).json()
    expect(t).toMatchObject({ url: 'https://app.example/p?q=1', ip: '9.9.9.9' })
    const plain = createServer(echo)
    const p = await (
      await plain.fetch(new Request('http://internal:3000/p', { headers }), {
        remoteAddress: '10.0.0.1',
      })
    ).json()
    expect(p).toMatchObject({ url: 'http://internal:3000/p', ip: '10.0.0.1' })
    // A forwarded host that isn't a host name is ignored.
    const named = createServer(echo, { trustProxy: true, forwardedHost: true })
    const evil = await (
      await named.fetch(
        new Request('http://internal/p', { headers: { 'x-forwarded-host': 'a b/c' } }),
      )
    ).json()
    expect(evil.url).toBe('http://internal/p')
  })
  test('a forwarded host that is not used is told once, unless the option says so', async () => {
    const told: string[] = []
    const warn = console.warn
    console.warn = (line: string) => void told.push(line)
    try {
      for (const more of [{}, { forwardedHost: false }, { forwardedHost: true }]) {
        const server = createServer(echo, { trustProxy: 1, ...more })
        for (const host of ['internal', 'shop.example', 'shop.example', 'a b/c'])
          await server.fetch(
            new Request('http://internal/p', { headers: { 'x-forwarded-host': host } }),
          )
      }
    } finally {
      console.warn = warn
    }
    expect(told).toHaveLength(1)
    expect(told[0]).toContain('X-Forwarded-Host is shop.example and Host is internal')
    expect(told[0]).toContain('server.forwardedHost')
  })
  // `crates/fyrqo-server/tests/security.rs` runs the same cases against the Rust server.
  const { cases }: { cases: ForwardedCase[] } = JSON.parse(
    readFileSync(
      join(import.meta.dir, '../../../../crates/fyrqo/tests/fixtures/forwarded.json'),
      'utf8',
    ),
  )
  for (const c of cases)
    test(`forwarded headers: ${c.name}`, async () => {
      const server = createServer(echo, {
        trustProxy: c.trust,
        ...(c.family === undefined ? {} : { forwardedHeaders: c.family }),
        ...(c.host === undefined ? {} : { forwardedHost: c.host }),
      })
      const res = await server.fetch(
        new Request('http://internal/p', { headers: new Headers(c.headers) }),
        { remoteAddress: '10.0.0.9' },
      )
      const { url, ip = null } = await res.json()
      expect({ url, ip }).toEqual({ url: c.url ?? 'http://internal/p', ip: c.ip })
    })
  test('request ids: generated, or reused from a trusted proxy if well-formed; custom header', async () => {
    const s = createServer(echo, { requestId: true })
    const res = await s.fetch(new Request('http://x/'))
    const id = res.headers.get('x-request-id') as string
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    expect((await res.json()).id).toBe(id)
    const viaProxy = createServer(echo, { requestId: { header: 'x-trace' }, trustProxy: 1 })
    expect(
      (
        await viaProxy.fetch(new Request('http://x/', { headers: { 'x-trace': 'abc-123' } }))
      ).headers.get('x-trace'),
    ).toBe('abc-123')
    const bad = await viaProxy.fetch(
      new Request('http://x/', { headers: { 'x-trace': 'has spaces' } }),
    )
    expect(bad.headers.get('x-trace')).not.toBe('has spaces')
    // Without trust, a client-sent id is not reused.
    const untrusted = await s.fetch(
      new Request('http://x/', { headers: { 'x-request-id': 'mine' } }),
    )
    expect(untrusted.headers.get('x-request-id')).not.toBe('mine')
  })
  test('health: off by default; on, a custom path, or per stage; 503 while draining', async () => {
    expect(
      (await createServer(echo).fetch(new Request('http://x/_fyrqo/health'))).headers.get(
        'content-type',
      ),
    ).toContain('json')
    const off = await (await createServer(echo).fetch(new Request('http://x/_fyrqo/health'))).json()
    expect(off.url).toBeDefined()
    const s = createServer(echo, { health: true })
    const ok = await s.fetch(new Request('http://x/_fyrqo/health'))
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ status: 'ok' })
    s.drain()
    expect(s.draining).toBe(true)
    const draining = await s.fetch(new Request('http://x/_fyrqo/health'))
    expect(draining.status).toBe(503)
    expect(draining.headers.get('connection')).toBe('close')
    const custom = createServer(echo, { health: { path: '/healthz' } })
    expect((await custom.fetch(new Request('http://x/healthz'))).status).toBe(200)
    const perStage = createServer(echo, { health: { dev: true, production: false } })
    expect(
      (await (await perStage.fetch(new Request('http://x/_fyrqo/health'))).json()).url,
    ).toBeDefined()
  })
  test('body limit: declared and streamed bodies over it get 413; under it pass through', async () => {
    const s = createServer(echo, { limits: { bodyBytes: 10 } })
    const declared = await s.fetch(
      new Request('http://x/', {
        method: 'POST',
        body: 'x'.repeat(11),
        headers: { 'content-length': '11' },
      }),
    )
    expect(declared.status).toBe(413)
    const stream = (n: number): ReadableStream<Uint8Array> =>
      new ReadableStream({
        start(c) {
          for (let i = 0; i < n; i++) c.enqueue(new Uint8Array(4))
          c.close()
        },
      })
    const streamed = await s.fetch(
      new Request('http://x/', { method: 'POST', body: stream(4), duplex: 'half' } as RequestInit),
    )
    expect(streamed.status).toBe(413)
    const ok = await s.fetch(
      new Request('http://x/', { method: 'POST', body: stream(2), duplex: 'half' } as RequestInit),
    )
    expect(ok.status).toBe(200)
  })
  test('app errors become a plain 500; compression (opt-in) applies to app responses', async () => {
    const boom = createServer(() => {
      throw new Error('boom')
    })
    const res = await boom.fetch(new Request('http://x/'))
    expect(res.status).toBe(500)
    expect(await res.text()).toBe('Internal Server Error')
    const encoding = async (compression?: ServeOptions['compression']): Promise<string | null> => {
      const s = createServer(
        () => new Response('a'.repeat(2000), { headers: { 'content-type': 'text/plain' } }),
        compression === undefined ? {} : { compression },
      )
      const r = await s.fetch(new Request('http://x/', { headers: { 'accept-encoding': 'br' } }))
      return r.headers.get('content-encoding')
    }
    // Off unless `true` or settings turn it on (RFC 0031); settings with `enabled: false` stay off.
    expect(await encoding()).toBeNull()
    expect(await encoding(false)).toBeNull()
    expect(await encoding(true)).toBe('br')
    expect(await encoding({ encodings: ['gzip', 'br'] })).toBe('br')
    expect(await encoding({ enabled: false })).toBeNull()
  })
  test("serverWith, the hosts' server, compresses only with the compression() plugin's code", async () => {
    const text = () => new Response('a'.repeat(2000), { headers: { 'content-type': 'text/plain' } })
    const ask = new Request('http://x/', { headers: { 'accept-encoding': 'br' } })
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const without = serverWith(text, { compression: true })
      expect((await without.fetch(ask.clone())).headers.get('content-encoding')).toBeNull()
      expect(String(warn.mock.calls[0]?.[0])).toContain("without the compression() plugin's code")
    } finally {
      warn.mockRestore()
    }
    const lean = serverWith(text, { compression: true, compress: compressor })
    expect((await lean.fetch(ask.clone())).headers.get('content-encoding')).toBe('br')
  })
  test('a POST to a hashed asset path cannot replace the asset for later GETs', async () => {
    const asset = `console.log('real asset')${'/*pad*/'.repeat(200)}`
    mkdirSync(join(dir, '_fyrqo'), { recursive: true })
    writeFileSync(join(dir, '_fyrqo', 'app-abc.js'), asset)
    const s = createServer(
      () =>
        new Response(`<h1>Not found</h1>${'x'.repeat(2000)}`, {
          status: 404,
          headers: { 'content-type': 'text/html' },
        }),
      { static: { dir }, compression: true },
    )
    const at = (method: string): Request =>
      new Request('http://x/_fyrqo/app-abc.js', {
        method,
        headers: { accept: 'text/html', 'accept-encoding': 'gzip' },
      })
    expect((await s.fetch(at('POST'))).status).toBe(404)
    const r = await s.fetch(at('GET'))
    expect(r.status).toBe(200)
    expect(r.headers.get('content-type')).toContain('text/javascript')
    expect(gunzipSync(Buffer.from(await r.arrayBuffer())).toString()).toBe(asset)
  })
  test('logs: off by default; a custom writer gets each entry', async () => {
    const entries: LogEntry[] = []
    const s = createServer(echo, { logs: { write: (e) => entries.push(e) }, requestId: true })
    await s.fetch(new Request('http://x/a?b=1'), { remoteAddress: '1.1.1.1' })
    expect(entries[0]).toMatchObject({ method: 'GET', path: '/a?b=1', status: 200, ip: '1.1.1.1' })
    expect(entries[0]?.id).toMatch(/^[0-9a-f-]{36}$/)
  })
  test('logs: secrets in the query are redacted, any case, plus logs.redact; times are ISO', async () => {
    const entries: LogEntry[] = []
    const s = createServer(echo, { logs: { write: (e) => entries.push(e), redact: ['Email'] } })
    await s.fetch(
      new Request('http://x/cb?code=abc&state=s1&Access_Token=t&email=a%40b&page=2&flag'),
    )
    expect(entries[0]?.path).toBe(
      '/cb?code=[redacted]&state=s1&Access_Token=[redacted]&email=[redacted]&page=2&flag',
    )
    expect(entries[0]?.runtime).toBe('js')
    expect(entries[0]?.time).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)
  })
  test('in-flight tracking and waitUntil: idle() waits for both', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    let background = false
    const s = createServer(async (_r, p) => {
      p.waitUntil(
        gate.then(() => {
          background = true
        }),
      )
      p.ctx.waitUntil(Promise.reject(new Error('logged, not thrown')))
      return new Response('ok')
    })
    const error = console.error
    console.error = () => {}
    try {
      const res = await s.fetch(new Request('http://x/'))
      expect(await res.text()).toBe('ok')
      expect(s.inflight).toBe(0)
      let idle = false
      const waiting = s.idle().then(() => {
        idle = true
      })
      await Bun.sleep(5)
      expect(idle).toBe(false)
      release()
      await waiting
      expect(background).toBe(true)
    } finally {
      console.error = error
    }
  })
})
