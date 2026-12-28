import { afterAll, afterEach, expect, test } from 'bun:test'
import { brotliCompressSync, deflateRawSync, deflateSync, gzipSync } from 'node:zlib'
import { allowedHost, configureFetch, fetch } from '../../src/server/outbound.ts'

// The upstream: what each path answers. The messages checked here are the Rust runtime's
// (`crates/fyrqo-server/tests/outbound.rs`), word for word.
const upstream = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  async fetch(req) {
    const url = new URL(req.url)
    if (url.pathname === '/json')
      return Response.json(
        { a: 1 },
        {
          headers: [
            ['x-many', 'one'],
            ['x-many', 'two'],
          ],
        },
      )
    if (url.pathname === '/echo')
      return Response.json({
        method: req.method,
        authorization: req.headers.get('authorization'),
        cookie: req.headers.get('cookie'),
        type: req.headers.get('content-type'),
        agent: req.headers.get('user-agent'),
        body: await req.text(),
      })
    if (url.pathname === '/slow') {
      await Bun.sleep(Number(url.search.slice(1) || 2000))
      return new Response('late')
    }
    if (url.pathname === '/length') return new Response(req.headers.get('content-length'))
    // Two files after each other, as a log server joins them; and `deflate` without its zlib header.
    if (url.pathname === '/joined')
      return new Response(Buffer.concat([gzipSync('one '), gzipSync('two')]), {
        headers: { 'content-encoding': 'gzip' },
      })
    if (url.pathname === '/raw')
      return new Response(deflateRawSync('one two'), { headers: { 'content-encoding': 'deflate' } })
    // A body with zeros after it, up to a full block.
    if (url.pathname === '/padded') {
      const coding = url.search.slice(1)
      const coded = { gzip: gzipSync, deflate: deflateSync }[coding] ?? brotliCompressSync
      return new Response(Buffer.concat([coded('one two'), Buffer.alloc(500)]), {
        headers: { 'content-encoding': coding },
      })
    }
    if (url.pathname === '/big') return new Response('x'.repeat(2000))
    if (url.pathname === '/gzip')
      return new Response(gzipSync('y'.repeat(4000)), { headers: { 'content-encoding': 'gzip' } })
    if (url.pathname === '/to') {
      const [status, to] = url.search.slice(1).split(/&(.*)/s)
      return new Response(null, { status: Number(status), headers: { location: to ?? '/' } })
    }
    if (url.pathname === '/loop')
      return new Response(null, { status: 302, headers: { location: '/loop' } })
    if (url.pathname === '/count') {
      await Bun.sleep(200)
      return new Response('ok')
    }
    return new Response('not found', { status: 404 })
  },
})
const base = `http://127.0.0.1:${upstream.port}`

afterEach(() => configureFetch(undefined))
afterAll(() => upstream.stop(true))

const thrown = async (call: Promise<unknown>): Promise<{ name: string; message: string }> => {
  try {
    await call
  } catch (e) {
    if (e instanceof Error) return { name: e.name, message: e.message }
  }
  throw new Error('expected an error')
}

test('status, headers and JSON', async () => {
  const res = await fetch(`${base}/json`)
  expect([res.ok, res.status, res.statusText]).toEqual([true, 200, 'OK'])
  expect(res.headers.get('X-Many')).toBe('one, two')
  expect(res.headers.get('x-none')).toBeNull()
  expect(((await res.json()) as { a: number }).a).toBe(1)
  expect(await thrown(res.text())).toEqual({
    name: 'TypeError',
    message: 'fetch: the body has already been read',
  })
  const missing = await fetch(`${base}/nothing`)
  expect([missing.ok, missing.status]).toEqual([false, 404])
  expect(await missing.text()).toBe('not found')
})

test('the request carries method, headers, body and the defaults', async () => {
  const res = await fetch(`${base}/echo`, {
    method: 'post',
    headers: { authorization: 'Bearer t', connection: 'close' },
    body: 'hello',
  })
  expect(await res.json()).toEqual({
    method: 'POST',
    authorization: 'Bearer t',
    cookie: null,
    type: 'text/plain;charset=UTF-8',
    agent: 'fyrqo',
    body: 'hello',
  })
  expect((await thrown(fetch('http://127.0.0.1:1/', { body: 'x' }))).message).toBe(
    'fetch: a GET request cannot have a body',
  )
  expect((await thrown(fetch('http://127.0.0.1:1/', { method: 'TRACE' }))).message).toBe(
    'fetch: TRACE is not allowed',
  )
  expect((await thrown(fetch('/relative'))).message).toBe('fetch: /relative is not a valid URL')
  expect((await thrown(fetch('file:///etc/passwd'))).message).toBe(
    'fetch: file: URLs are not supported in server code',
  )
})

test('a text body gets its type, and a GET has none', async () => {
  for (const body of ['b', '']) {
    const got = (await (await fetch(`${base}/echo`, { method: 'POST', body })).json()) as object
    expect(got).toMatchObject({ type: 'text/plain;charset=UTF-8', body })
  }
  for (const method of ['GET', 'HEAD'])
    expect(await thrown(fetch(`${base}/echo`, { method, body: 'b' }))).toEqual({
      name: 'TypeError',
      message: `fetch: a ${method} request cannot have a body`,
    })
})

test('an empty POST, a joined answer, and an address with a password', async () => {
  for (const method of ['POST', 'PUT', 'PATCH'])
    expect([method, await (await fetch(`${base}/length`, { method })).text()]).toEqual([
      method,
      '0',
    ])
  for (const path of ['/joined', '/raw', '/padded?gzip', '/padded?deflate', '/padded?br'])
    expect([path, await (await fetch(`${base}${path}`)).text()]).toEqual([path, 'one two'])
  const named = `http://user:secret@127.0.0.1:${upstream.port}/echo`
  for (const url of [named, `${base}/to?302&${named}`])
    expect(await thrown(fetch(url))).toEqual({
      name: 'TypeError',
      message:
        'fetch: an address cannot have a user name or a password in it: send an `authorization` header',
    })
})

test('redirects follow the Fetch standard', async () => {
  const post = (body: string): RequestInit => ({
    method: 'POST',
    headers: { authorization: 'Bearer t', cookie: 'c=1' },
    body,
  })
  type Seen = { method: string; body: string; type: string | null; authorization: string | null }
  // 303: a GET without the body; same origin, credentials kept.
  let res = await fetch(`${base}/to?303&/echo`, post('b'))
  expect(res.redirected).toBe(true)
  let seen = (await res.json()) as Seen
  expect([seen.method, seen.body, seen.type, seen.authorization]).toEqual([
    'GET',
    '',
    null,
    'Bearer t',
  ])
  // 307: method and body kept.
  seen = (await (await fetch(`${base}/to?307&/echo`, post('b'))).json()) as Seen
  expect([seen.method, seen.body]).toEqual(['POST', 'b'])
  // Another origin (localhost, not 127.0.0.1): credentials dropped.
  const other = `http://localhost:${upstream.port}/echo`
  res = await fetch(`${base}/to?307&${other}`, post('b'))
  expect(await res.json()).toMatchObject({ authorization: null, cookie: null, body: 'b' })
  configureFetch({ redirects: 3 })
  expect(await thrown(fetch(`${base}/loop`))).toEqual({
    name: 'TypeError',
    message: 'fetch: more than 3 redirects (server.fetch.redirects)',
  })
  configureFetch({ allow: ['127.0.0.1'] })
  expect((await thrown(fetch(`${base}/to?302&${other}`))).message).toBe(
    `fetch: localhost:${upstream.port} is not in server.fetch.allow`,
  )
})

test("redirect: 'manual' gives the redirect itself, and 'error' fails on one", async () => {
  const paths: string[] = []
  const site = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(req) {
      const { pathname } = new URL(req.url)
      paths.push(pathname)
      if (pathname === '/end') return new Response('the end')
      return new Response('moved', {
        status: 302,
        headers: { location: '/end', 'set-cookie': 'state=1' },
      })
    },
  })
  const at = `http://127.0.0.1:${site.port}`
  try {
    const res = await fetch(`${at}/start`, { redirect: 'manual' })
    expect([res.status, res.redirected, res.url]).toEqual([302, false, `${at}/start`])
    expect([res.headers.get('location'), res.headers.get('set-cookie')]).toEqual([
      '/end',
      'state=1',
    ])
    expect(await res.text()).toBe('moved')
    expect(await thrown(fetch(`${at}/start`, { redirect: 'error' }))).toEqual({
      name: 'TypeError',
      message: 'fetch failed',
    })
    expect(paths).toEqual(['/start', '/start'])
    expect(await (await fetch(`${at}/end`, { redirect: 'error' })).text()).toBe('the end')
    // The limits still hold: one request is one call.
    configureFetch({ allow: ['example.com'] })
    expect((await thrown(fetch(`${at}/start`, { redirect: 'manual' }))).message).toBe(
      `fetch: 127.0.0.1:${site.port} is not in server.fetch.allow`,
    )
  } finally {
    site.stop(true)
  }
})

test('integrity is checked on the answer the call ends with', async () => {
  const hash = (text: string, size = '256') =>
    `sha${size}-${new Bun.CryptoHasher(size === '256' ? 'sha256' : 'sha512').update(text).digest('base64')}`
  const body = 'x'.repeat(2000)
  const wrong = { name: 'TypeError', message: 'fetch failed' }
  for (const path of ['/big', '/to?302&/big']) {
    const res = await fetch(base + path, { integrity: hash(body) })
    expect([res.status, res.url, res.redirected]).toEqual([200, `${base}/big`, path !== '/big'])
    expect(await res.text()).toBe(body)
    expect(await thrown(fetch(base + path, { integrity: hash('other') }))).toEqual(wrong)
  }
  // Of several, one of the strongest algorithm has to fit; an unknown one says nothing.
  const both = `${hash(body)} ${hash('other', '512')}`
  expect(await thrown(fetch(`${base}/big`, { integrity: both }))).toEqual(wrong)
  const urlSafe = hash(body, '512').replaceAll('+', '-').replaceAll('/', '_')
  const listed = `${hash('other', '512')} ${urlSafe}?ct=text/plain`
  expect((await fetch(`${base}/big`, { integrity: listed })).status).toBe(200)
  expect((await fetch(`${base}/big`, { integrity: 'md5-abc' })).status).toBe(200)
  configureFetch({ responseBytes: 1000 })
  expect((await thrown(fetch(`${base}/big`, { integrity: hash(body) }))).message).toBe(
    'fetch: the response is over 1000 bytes (server.fetch.responseBytes)',
  )
})

test("a host's own option goes to each request of the call", async () => {
  const real = globalThis.fetch
  const cf = { cacheTtl: 5 }
  const got: unknown[] = []
  globalThis.fetch = Object.assign(
    async (_input: unknown, init?: RequestInit) => {
      got.push(Reflect.get(init ?? {}, 'cf'))
      return got.length === 1
        ? new Response(null, { status: 302, headers: { location: '/next' } })
        : new Response('ok')
    },
    { preconnect: real.preconnect },
  )
  try {
    const options: object = { cf }
    expect(await (await fetch('https://a.test/', { ...options })).text()).toBe('ok')
    expect(got).toEqual([cf, cf])
  } finally {
    globalThis.fetch = real
  }
})

test('a form is sent with the boundary its body has', async () => {
  const form = new FormData()
  form.set('note', 'hi')
  form.set('file', new File(['data'], 'x.txt', { type: 'text/plain' }))
  for (const path of ['/echo', '/to?307&/echo']) {
    const res = await fetch(base + path, { method: 'POST', body: form })
    const sent = (await res.json()) as { type: string; body: string }
    const read = await new Response(sent.body, {
      headers: { 'content-type': sent.type },
    }).formData()
    expect([read.get('note'), (read.get('file') as File).name]).toEqual(['hi', 'x.txt'])
  }
})

test('limits: time, size and failures', async () => {
  configureFetch({ timeoutMs: 200 })
  const started = performance.now()
  expect(await thrown(fetch(`${base}/slow`))).toEqual({
    name: 'TimeoutError',
    message: 'fetch: no answer within 200 ms (server.fetch.timeoutMs)',
  })
  expect(performance.now() - started).toBeLessThan(1500)
  configureFetch(undefined)
  expect(await thrown(fetch(`${base}/slow`, { signal: AbortSignal.timeout(100) }))).toEqual({
    name: 'TimeoutError',
    message: 'The operation timed out.',
  })
  configureFetch({ responseBytes: 1000 })
  expect((await thrown((await fetch(`${base}/big`)).text())).message).toBe(
    'fetch: the response is over 1000 bytes (server.fetch.responseBytes)',
  )
  expect((await thrown((await fetch(`${base}/gzip`)).text())).message).toContain('over 1000 bytes')
  configureFetch(undefined)
  expect(await (await fetch(`${base}/gzip`)).text()).toBe('y'.repeat(4000))
  // Nothing listening: `TypeError: fetch failed`, the reason as the cause.
  const closed = Bun.serve({ port: 0, fetch: () => new Response() })
  const port = closed.port
  closed.stop(true)
  try {
    await fetch(`http://127.0.0.1:${port}/`)
    throw new Error('expected an error')
  } catch (e) {
    expect(e).toBeInstanceOf(TypeError)
    expect((e as TypeError).message).toBe('fetch failed')
    expect((e as TypeError).cause).toBeDefined()
  }
})

test('calls run at once; connectionsPerHost makes them wait their turn', async () => {
  let started = performance.now()
  const all = await Promise.all(
    Array.from({ length: 8 }, async () => (await fetch(`${base}/count`)).text()),
  )
  expect(all).toEqual(Array(8).fill('ok'))
  expect(performance.now() - started).toBeLessThan(1000)
  configureFetch({ connectionsPerHost: 1 })
  started = performance.now()
  await Promise.all([
    fetch(`${base}/count`).then((r) => r.text()),
    fetch(`${base}/count`).then((r) => r.text()),
  ])
  expect(performance.now() - started).toBeGreaterThanOrEqual(390)
  // Answers waiting, unread, for their siblings hold no turn: no deadlock.
  const unread = await Promise.all([fetch(`${base}/count`), fetch(`${base}/count`)])
  expect(unread.map((r) => r.status)).toEqual([200, 200])
})

test('without connectionsPerHost no call waits for another one', async () => {
  let now = 0
  let most = 0
  let all = (): void => {}
  const together = new Promise<void>((resolve) => {
    all = resolve
  })
  const backend = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch() {
      most = Math.max(most, ++now)
      // Each answer waits until all calls are here.
      if (now === 200) all()
      await together
      return new Response('ok')
    },
  })
  configureFetch({ timeoutMs: 5000 })
  try {
    const answers = await Promise.all(
      Array.from({ length: 200 }, async () => (await fetch(backend.url)).text()),
    )
    expect([answers.length, new Set(answers), most]).toEqual([200, new Set(['ok']), 200])
  } finally {
    await backend.stop(true)
  }
})

test('calls given up while they work or wait for their turn hold none of it', async () => {
  let stalled = true
  const backend = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      if (stalled)
        await new Promise((left) => request.signal.addEventListener('abort', left, { once: true }))
      return new Response('ok')
    },
  })
  configureFetch({ connectionsPerHost: 2, timeoutMs: 2000 })
  try {
    // Each visitor needs more calls than may run at once, and leaves.
    const visitors = Array.from({ length: 3 }, async () => {
      const visit = new AbortController()
      const calls = Array.from({ length: 4 }, () => fetch(backend.url, { signal: visit.signal }))
      setTimeout(() => visit.abort(), 50)
      return Promise.allSettled(calls)
    })
    const ended = (await Promise.all(visitors)).flat()
    expect(ended.filter((call) => call.status === 'rejected')).toHaveLength(12)
    stalled = false
    expect(await (await fetch(backend.url)).text()).toBe('ok')
  } finally {
    await backend.stop(true)
  }
})

test('allow: a host, a host and port, or a domain and its subdomains', () => {
  const u = (s: string): URL => new URL(s)
  expect(allowedHost(u('https://api.example.com/x'), undefined)).toBe(true)
  expect(allowedHost(u('https://api.example.com/x'), ['api.example.com'])).toBe(true)
  expect(allowedHost(u('http://localhost:8080/'), ['localhost:8080'])).toBe(true)
  expect(allowedHost(u('http://localhost:8081/'), ['localhost:8080'])).toBe(false)
  expect(allowedHost(u('https://a.b.example.com/'), ['*.example.com'])).toBe(true)
  expect(allowedHost(u('https://example.com/'), ['*.example.com'])).toBe(false)
  expect(allowedHost(u('https://evilexample.com/'), ['*.example.com'])).toBe(false)
})

test('no retry by default (RFC 0031 §9): a failure the app sees is the only try the upstream saw', async () => {
  let hits = 0
  const busy = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch() {
      hits++
      return new Response('busy', { status: 503 })
    },
  })
  // Reads each request, then closes the connection without an answer.
  let tries = 0
  const { createServer } = await import('node:net')
  const closing = createServer((socket) =>
    socket.once('data', () => {
      tries++
      socket.destroy()
    }),
  )
  await new Promise<void>((done) => closing.listen(0, '127.0.0.1', done))
  const port = (closing.address() as { port: number }).port
  try {
    for (const method of ['GET', 'POST']) {
      const before = hits
      expect((await fetch(`http://127.0.0.1:${busy.port}/`, { method })).status).toBe(503)
      expect(hits - before).toBe(1)
      const was = tries
      expect((await thrown(fetch(`http://127.0.0.1:${port}/`, { method }))).message).toBe(
        'fetch failed',
      )
      expect(tries - was).toBe(1)
    }
  } finally {
    busy.stop(true)
    closing.close()
  }
})

test('text and JSON are read as the standard says, within the limit, whatever length is stated', async () => {
  const real = globalThis.fetch
  const answers = async (body: BodyInit, headers: Record<string, string> = {}) => {
    globalThis.fetch = Object.assign(async () => new Response(body, { headers }), {
      preconnect: () => {},
    })
    return fetch('http://made.test/')
  }
  const known = (length: number) => ({ 'content-length': String(length) })
  try {
    const marked = new TextEncoder().encode('\ufeff{"a":"ü"}')
    for (const headers of [{}, known(marked.byteLength)]) {
      expect(await (await answers(marked, headers)).json()).toEqual({ a: 'ü' })
      const twice = await answers(marked, headers)
      expect(await twice.text()).toBe('{"a":"ü"}')
      expect(await thrown(twice.text())).toEqual({
        name: 'TypeError',
        message: 'fetch: the body has already been read',
      })
      expect((await thrown((await answers('no json', headers)).json())).name).toBe('SyntaxError')
    }
    configureFetch({ responseBytes: 9 })
    // An answer that was made can state a length it does not have: the bytes count, not the characters.
    for (const text of ['x'.repeat(10), 'ü'.repeat(5), '€€€€'])
      expect(await thrown((await answers(text, known(1))).text()), text).toEqual({
        name: 'TypeError',
        message: 'fetch: the response is over 9 bytes (server.fetch.responseBytes)',
      })
    expect(await (await answers('€€€', known(9))).text()).toBe('€€€')
  } finally {
    globalThis.fetch = real
  }
})

test('a redirect to another origin leaves the headers of later calls as they are', async () => {
  const other = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('there') })
  try {
    expect(await (await fetch(`${base}/to?302&http://127.0.0.1:${other.port}/`)).text()).toBe(
      'there',
    )
    const after = (await (await fetch(`${base}/echo`)).json()) as { agent: string; type: unknown }
    expect(after).toMatchObject({ agent: expect.stringMatching(/^fyrqo/i), type: null })
  } finally {
    other.stop(true)
  }
})
