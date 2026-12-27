import { expect, test } from 'bun:test'
import { createHandler } from '#server'
import { createDataClient } from '../../src/openapi/client.ts'
import { diffDocuments } from '../../src/openapi/diff.ts'
import {
  apiDts,
  file,
  openapiDocument,
  paginate,
  route,
  s,
  stream,
} from '../../src/openapi/index.ts'

const manifest = { loader: '', islands: {} }
function downloads(source: () => Response | Blob) {
  const GET = () => file(source(), { range: true, lastModified: 0, etag: '"v1"' })
  const handle = createHandler({
    manifest,
    routes: [{ id: '', pattern: '/', layouts: [], endpoint: { GET } }],
  })
  return (headers: HeadersInit, method = 'GET') =>
    handle(new Request('https://host/', { headers, method }))
}

test('dynamic downloads share static ranges and validators for files, blobs and streams', async () => {
  const bytes = 'abcdef'
  for (const source of [
    () => new Response(bytes),
    () => new Blob([bytes]),
    () => new Response(bytes, { headers: { 'content-length': '6' } }),
  ]) {
    const send = downloads(source)
    const fresh = await send({ range: 'bytes=1-3', 'if-range': '"v1"' })
    expect(fresh.status).toBe(206)
    expect(fresh.headers.get('etag')).toBe('"v1"')
    expect(fresh.headers.get('content-range')).toBe('bytes 1-3/6')
    expect(fresh.headers.get('last-modified')).toBe(new Date(0).toUTCString())
    expect(await fresh.text()).toBe('bcd')
    expect(await (await send({ range: 'bytes=-2' })).text()).toBe('ef')
    expect(await (await send({ range: 'bytes=1-', 'if-range': 'W/"v1"' })).text()).toBe(bytes)
    expect((await send({ range: 'bytes=9-' })).status).toBe(416)
    const cached = await send({ 'if-none-match': '"v1"' })
    expect(cached.status).toBe(304)
    expect(cached.body).toBeNull()
    expect(cached.headers.get('content-length')).toBe('6')
    expect(cached.headers.get('etag')).toBe(fresh.headers.get('etag'))
    expect((await send({ 'if-modified-since': new Date(0).toUTCString() })).status).toBe(304)
    const head = await send({ range: 'bytes=1-' }, 'HEAD')
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
    expect(head.headers.get('content-length')).toBe('6')
  }
  expect((await downloads(() => new Blob())({ range: 'bytes=-5' })).status).toBe(416)
})

test('implicit string download headers survive ranges and empty responses', async () => {
  for (const headers of [
    { range: 'bytes=1-2' },
    { range: 'bytes=99-' },
    { 'if-none-match': '"v1"' },
  ]) {
    const result = await downloads(() => new Response('text'))(headers)
    // In small letters where a server on Bun 1.4 has run in this process before: it says the type itself.
    expect(result.headers.get('content-type')).toMatch(/^text\/plain;charset=utf-8$/i)
    const custom = await downloads(
      () => new Response('data', { headers: { 'content-type': 'application/octet-stream' } }),
    )(headers)
    expect(custom.headers.get('content-type')).toBe('application/octet-stream')
  }
})

test('a file keeps to its own type: nosniff on every answer of it, unless the app set the header', async () => {
  const own = (headers: HeadersInit) => new Response('<b>file', { headers })
  for (const source of [
    () => new Blob(['<b>file'], { type: 'image/png' }),
    () => own({ 'content-type': 'image/png' }),
    // Encoded by the app: its body goes as it is, the header with it.
    () => own({ 'content-type': 'image/png', 'content-encoding': 'identity' }),
  ])
    for (const [headers, method] of [
      [{}, 'GET'],
      [{}, 'HEAD'],
      [{ range: 'bytes=1-2' }, 'GET'],
      [{ range: 'bytes=99-' }, 'GET'],
      [{ 'if-none-match': '"v1"' }, 'GET'],
    ] as const) {
      const answer = await downloads(source)(headers, method)
      expect(answer.headers.get('x-content-type-options')).toBe('nosniff')
      expect(answer.headers.get('content-type')).toBe('image/png')
    }
  const chosen = await downloads(() => own({ 'x-content-type-options': 'off' }))({})
  expect(chosen.headers.get('x-content-type-options')).toBe('off')
  // Anything but a file's own answer passes through.
  const missing = await downloads(() => new Response('none', { status: 404 }))({})
  expect([missing.status, missing.headers.has('x-content-type-options')]).toEqual([404, false])
})

type Data = {
  '/files': { post: { body: { file: File; n: number }; response: { text: string; n: number } } }
  '/items': {
    get: {
      query: { q: string; cursor?: string; limit: number }
      response: { items: string[]; next: string | null }
    }
  }
  '/events': { get: { response: AsyncIterable<{ text: string }> } }
}
const client = (respond: (request: Request) => Response | Promise<Response>) =>
  createDataClient<Data>({
    baseUrl: 'https://host',
    fetch: Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => respond(new Request(input, init)),
      { preconnect: fetch.preconnect },
    ),
  })

test('the data client sends a Blob with scalars as multipart, with a fetch-generated boundary', async () => {
  const POST = route({ body: s.object({ file: s.file(), n: s.integer() }) }, async (_, { body }) =>
    Response.json({ text: await body.file.text(), n: body.n }),
  )
  const serve = createHandler({
    manifest,
    routes: [{ id: '', pattern: '/', layouts: [], endpoint: { POST } }],
  })
  const api = client((request) => {
    expect(request.headers.get('content-type')).toContain('multipart/form-data; boundary=')
    return serve(new Request('https://host/', request))
  })
  expect(
    await api.post('/files', {
      headers: { 'content-type': 'text/plain' },
      body: { file: new Blob(['hello']), n: 7 },
    }),
  ).toEqual({ text: 'hello', n: 7 })
})

test('pagination preserves filters and uses opaque cursors, never a response URL', async () => {
  const calls: string[] = []
  const cursor = 'A + / ? 💬'
  const handle = createHandler({
    manifest,
    routes: [
      {
        id: '',
        pattern: '/',
        layouts: [],
        endpoint: {
          GET: ({ url }) => {
            const second = url.searchParams.has('cursor')
            return paginate({
              items: [second ? 'B' : 'A'],
              cursor: second ? null : cursor,
              limit: 1,
            })
          },
        },
      },
    ],
  })
  const api = client(async (request) => {
    calls.push(request.url)
    const result = await handle(new Request(request.url.replace('/items', '/')))
    if (calls.length === 1) {
      expect(result.headers.get('link')).toBe(
        '</?q=a+b&limit=1&cursor=A+%2B+%2F+%3F+%F0%9F%92%AC>; rel="next"',
      )
      result.headers.set('link', '<https://untrusted.test>; rel="next"')
    } else expect(result.headers.has('link')).toBe(false)
    return result
  })
  const query = { q: 'a b', limit: 1 }
  const pages = []
  for await (const page of api.pages('/items', { query })) pages.push(page)
  expect(pages).toEqual([
    { items: ['A'], next: cursor },
    { items: ['B'], next: null },
  ])
  expect(calls).toHaveLength(2)
  const second = new URL(calls[1] ?? '')
  expect(second.origin).toBe('https://host')
  expect(second.searchParams.get('cursor')).toBe(cursor)
  expect(second.searchParams.get('q')).toBe('a b')
  expect(query).not.toHaveProperty('cursor')
  const repeating = client(() => Response.json({ items: [], next: 'again' }))
  const run = async () => {
    for await (const _ of repeating.pages('/items', { query })) {
      /* exhaust */
    }
  }
  await expect(run()).rejects.toThrow('Repeated pagination cursor')
})

test('SSE preserves UTF-8 and event boundaries, handles CRLF and multiline data and closes the source on break', async () => {
  const text = '🌙'
  const raw = new TextEncoder().encode(
    `: heartbeat\r\nevent: alert\r\ndata: {\r\ndata: "text":"${text}"}\r\n\r\ndata: {"text":"2"}\r\rdata: incomplete`,
  )
  const api = client(
    () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            for (const b of raw) c.enqueue(Uint8Array.of(b))
            c.close()
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      ),
  )
  const values = []
  for await (const event of await api.get('/events')) values.push(event.text)
  expect(values).toEqual([text, '2'])
  let closed = false
  async function* messages() {
    try {
      yield { text: 'one' }
      yield { text: 'two' }
    } finally {
      closed = true
    }
  }
  const live = client(() => stream(messages()))
  for await (const value of await live.get('/events')) {
    expect(value.text).toBe('one')
    break
  }
  expect(closed).toBe(true)
})
test('the OpenAPI document and breaking-change check describe the event data and upload constraints', () => {
  const doc = (event: typeof s.string | typeof s.number, maxBytes: number) =>
    openapiDocument(
      [
        {
          id: '',
          pattern: '/',
          layouts: [],
          endpoint: {
            GET: route({ responses: { 200: s.stream(s.object({ id: event() })) } }, () =>
              stream([]),
            ),
            POST: route({ body: s.object({ file: s.file({ maxBytes }) }) }, () =>
              Response.json({}),
            ),
          },
        },
      ],
      { info: { title: 'data', version: '1' } },
    )
  const base = doc(s.string, 80)
  expect(JSON.stringify(base)).toContain('"itemSchema"')
  expect(apiDts(base)).toContain('AsyncIterable<')
  const diff = diffDocuments(base, doc(s.number, 40))
  expect(diff.some((c) => c.breaking && c.at.includes('file bytes'))).toBe(true)
  expect(diff.some((c) => c.breaking && c.at.includes('event-stream'))).toBe(true)
})

test('the ETag plugin treats a cursor page as buffered JSON, including its conditional GET', async () => {
  const handle = createHandler({
    manifest,
    options: { etag: true },
    routes: [
      {
        id: '/',
        pattern: '/',
        layouts: [],
        endpoint: {
          GET: () => paginate({ items: [1], cursor: 'next', limit: 1 }),
        },
      },
    ],
  })
  const first = await handle(new Request('https://test/'))
  const etag = first.headers.get('etag')
  expect(etag).toBeTruthy()
  const same = await handle(
    new Request('https://test/', { headers: { 'if-none-match': etag ?? '' } }),
  )
  expect(same.status).toBe(304)
  expect(same.body).toBeNull()
})

test('single byte ranges slice undated and file-like blobs without hashing their bodies', async () => {
  for (const dated of [true, false]) {
    const source = new Blob(['x'.repeat(65536)])
    Object.defineProperty(source, 'arrayBuffer', {
      value() {
        throw new Error('whole blob read')
      },
    })
    Object.defineProperty(source, 'lastModified', { value: dated ? 1000 : undefined })
    const handle = createHandler({
      manifest,
      routes: [
        {
          id: '',
          pattern: '/',
          layouts: [],
          endpoint: { GET: () => file(source, { range: true }) },
        },
      ],
    })
    const response = await handle(new Request('https://host/', { headers: { range: 'bytes=4-4' } }))
    expect(response.status).toBe(206)
    expect(response.headers.has('etag')).toBe(dated)
    expect(await response.text()).toBe('x')
  }
})

test('event streams retain caller cancellation after the header deadline', async () => {
  let signal: AbortSignal | undefined
  const caller = new AbortController()
  const events = await client((request) => {
    signal = request.signal
    return stream([{ text: 'event' }])
  }).get('/events', { timeout: 5, signal: caller.signal })
  await Bun.sleep(25)
  expect(signal?.aborted).toBe(false)
  for await (const event of events) expect(event.text).toBe('event')
  caller.abort()
  expect(signal?.aborted).toBe(true)
})

test('a visitor who leaves an event stream is no failure', async () => {
  const failures: unknown[] = []
  let ended = 0
  /** Each waits for its next event when the visitor leaves, and one of them does not take it well. */
  async function* source(fails: boolean) {
    try {
      for (let i = 0; ; i++) {
        yield { text: String(i) }
        await Bun.sleep(5)
        if (fails && i) throw new Error('cut off')
      }
    } finally {
      ended++
    }
  }
  const handle = createHandler({
    manifest,
    hooks: { handleError: (e) => void failures.push(e.error) },
    routes: [false, true].map((fails) => ({
      id: `${fails}`,
      pattern: `/${fails}`,
      layouts: [],
      endpoint: { GET: () => stream(source(fails)) },
    })),
  })
  for (const path of ['false', 'true']) {
    const reader = (await handle(new Request(`https://host/${path}`))).body?.getReader()
    await reader?.read()
    await reader?.read()
    const next = reader?.read()
    await Bun.sleep(1)
    await reader?.cancel()
    expect((await next)?.done).toBe(true)
  }
  await Bun.sleep(20)
  expect([ended, failures]).toEqual([2, []])
})

test('a failed event stream reports the failure after delivering preceding events', async () => {
  const failures: unknown[] = []
  const error = new Error('internal')
  function* source() {
    yield { text: 'a' }
    yield { text: 'b' }
    throw error
  }
  const handle = createHandler({
    manifest,
    hooks: {
      handleError(e) {
        failures.push(e.error)
      },
    },
    routes: [
      { id: 'events', pattern: '/events', layouts: [], endpoint: { GET: () => stream(source()) } },
    ],
  })
  const events = await client((request) => handle(request)).get('/events')
  const seen: string[] = []
  const read = async () => {
    for await (const event of events) seen.push(event.text)
  }
  await expect(read()).rejects.toThrow('Event stream failed')
  expect(seen).toEqual(['a', 'b'])
  expect(failures).toEqual([error])
})
