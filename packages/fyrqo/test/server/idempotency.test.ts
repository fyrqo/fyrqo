import { describe, expect, mock, test } from 'bun:test'
import { memoryKv } from '../../src/data/index.ts'
import { createClient } from '../../src/openapi/client.ts'
import { contract } from '../../src/openapi/contract.ts'
import { backoff } from '../../src/openapi/retry.ts'
import { s } from '../../src/openapi/schema.ts'
import { createHandler, error } from '../../src/server/handler.ts'
import { idempotencyCode, idempotencyKey } from '../../src/server/idempotency.ts'

describe('idempotency keys', () => {
  test('keys: a structured-field string or bare, printable, at most 255', () => {
    expect(idempotencyKey('"8e03978e-40d5"')).toBe('8e03978e-40d5')
    expect(idempotencyKey('abc')).toBe('abc')
    expect(idempotencyKey('""')).toBeNull()
    expect(idempotencyKey('a b')).toBeNull()
    expect(idempotencyKey('x'.repeat(256))).toBeNull()
  })

  test('a repeat gets the first answer; another body a 422; no key or GET runs every time', async () => {
    let runs = 0
    let release: () => void = () => {}
    let slow = false
    const handle = createHandler({
      manifest: { islands: {}, loader: '' },
      routes: [
        {
          id: '/api/pay',
          pattern: '/api/pay',
          layouts: [],
          endpoint: {
            idempotent: { ttl: 60 },
            POST: async (ctx) => {
              runs++
              if (slow) await new Promise<void>((r) => (release = r))
              const body = await ctx.request.json()
              if (body.fail) return new Response('down', { status: 503 })
              const res = Response.json({ paid: body.amount, run: runs }, { status: 201 })
              res.headers.append('set-cookie', 'a=1')
              return res
            },
            GET: () => Response.json({ runs }),
          },
        },
      ],
    })
    const pay = (body: unknown, key?: string) =>
      handle(
        new Request('http://localhost/api/pay', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(key ? { 'idempotency-key': key } : {}),
          },
          body: JSON.stringify(body),
        }),
      )
    const first = await pay({ amount: 5 }, '"k1"')
    expect(first.status).toBe(201)
    expect(await first.json()).toEqual({ paid: 5, run: 1 })
    expect(first.headers.get('set-cookie')).toBe('a=1')
    const again = await pay({ amount: 5 }, '"k1"')
    expect(again.status).toBe(201)
    expect(first.headers.has('idempotency-replayed')).toBe(false)
    expect(again.headers.get('idempotency-replayed')).toBe('true')
    expect(await again.json()).toEqual({ paid: 5, run: 1 })
    expect(again.headers.get('content-type')).toContain('application/json')
    expect(again.headers.get('set-cookie')).toBeNull()
    expect((await pay({ amount: 6 }, '"k1"')).status).toBe(422)
    expect((await pay({ amount: 5 }, 'bad key')).status).toBe(400)
    await pay({ amount: 5 })
    expect(runs).toBe(2)
    // A server error is not kept: the same key may try again.
    expect((await pay({ fail: true }, '"k2"')).status).toBe(503)
    expect((await pay({ fail: true }, '"k2"')).status).toBe(503)
    expect(runs).toBe(4)
    // While the first still runs: 409, and when to come again.
    slow = true
    const pending = pay({ amount: 1 }, '"k3"')
    await Bun.sleep(5)
    const early = await pay({ amount: 1 }, '"k3"')
    expect([early.status, early.headers.get('retry-after')]).toEqual([409, '1'])
    release()
    expect((await pending).status).toBe(201)
  })
})

test('the same key cannot replay for another query, host, credential or representation', async () => {
  const kv = memoryKv()
  const handle = createHandler({
    hooks: { drivers: { kv } },
    manifest: { islands: {}, loader: '' },
    options: {
      api: {
        security: {
          key: { type: 'apiKey', in: 'header', name: 'X-Tenant' },
          ticket: { type: 'apiKey', in: 'cookie', name: 'ticket' },
        },
      },
    },
    routes: [
      {
        id: '/save',
        pattern: '/save',
        layouts: [],
        endpoint: { idempotent: {}, POST: () => new Response('receipt') },
      },
    ],
  })
  const send = (extra: Record<string, string> = {}, url = 'https://a.test/save?item=1') =>
    handle(
      new Request(url, {
        method: 'POST',
        headers: {
          'idempotency-key': 'scope',
          'content-type': 'text/plain',
          authorization: 'Bearer a',
          'x-tenant': 'one',
          cookie: 'ticket=1',
          ...extra,
        },
        body: 'quantity=1',
      }),
    )
  expect(await (await send()).text()).toBe('receipt')
  // The Rust runtime hashes this same request (including the declared authentication headers).
  expect((await kv.get<{ f: string }>('fyrqo:idem:/save::scope'))?.f).toBe(
    'bc92432d38885e80ce5eb53d553d37cf3c617eb60736017625d83c0481388900',
  )
  expect((await send({}, 'https://a.test/save?item=2')).status).toBe(422)
  expect((await send({}, 'https://b.test/save?item=1')).status).toBe(422)
  for (const [name, value] of Object.entries({
    authorization: 'Bearer b',
    'x-tenant': 'two',
    cookie: 'ticket=2',
    'content-type': 'application/octet-stream',
  }))
    expect((await send({ [name]: value })).status).toBe(422)
  expect(await (await send({ 'x-request-id': 'another-attempt' })).text()).toBe('receipt')
})

test('a form with files that is sent again is the same request, whatever its boundary', async () => {
  const kv = memoryKv()
  let runs = 0
  const handle = createHandler({
    hooks: { drivers: { kv } },
    manifest: { islands: {}, loader: '' },
    routes: [
      {
        id: '/save',
        pattern: '/save',
        layouts: [],
        endpoint: {
          idempotent: {},
          POST: async (ctx) => {
            const file = (await ctx.request.formData()).get('file')
            return new Response(`${++runs}: ${file instanceof File ? file.size : file}`)
          },
        },
      },
    ],
  })
  const part = (name: string, content: string) =>
    `Content-Disposition: form-data; name="${name}"\r\n\r\n${content}\r\n`
  const file = (content: string) =>
    `Content-Disposition: form-data; name="file"; filename="a.bin"\r\nContent-Type: image/png\r\n\r\n${content}\r\n`
  const send = async (
    key: string,
    parts: string[],
    boundary: string,
    type = `boundary=${boundary}`,
  ) => {
    const res = await handle(
      new Request('https://a.test/save', {
        method: 'POST',
        headers: { 'idempotency-key': key, 'content-type': `multipart/form-data; ${type}` },
        body: `--${boundary}\r\n${parts.join(`--${boundary}\r\n`)}--${boundary}--\r\n`,
      }),
    )
    return [res.status, await res.text()]
  }
  const order = [part('item', 'lamp'), file('\0PNG\n\r\n--\r\n')]
  expect(await send('k', order, '----WebKitFormBoundaryAAAA')).toEqual([200, '1: 11'])
  // (Browsers make boundaries of different lengths.)
  expect(await send('k', order, '----geckoformboundary7')).toEqual([200, '1: 11'])
  // The Rust runtime hashes this same request.
  expect((await kv.get<{ f: string }>('fyrqo:idem:/save::k'))?.f).toBe(
    'cae1e665b61a6a1eca919c90522338c543fe1e1481055df39d2f393a74fdc42e',
  )
  // Another file, a part more, and a file with a line that only looks like the end of a part.
  for (const other of [
    [part('item', 'lamp'), file('\0PNG')],
    [...order, part('note', '')],
    [`${part('item', 'lamp')}--\r\n${file('\0PNG\n\r\n--\r\n')}`],
  ])
    expect((await send('k', other, '----WebKitFormBoundaryBBBB'))[0]).toBe(422)
  expect((await send('k', order, 'x', 'charset=utf-8; boundary="x"'))[0]).toBe(422)
  expect(runs).toBe(1)
  // What `fetch` makes of the same form each time.
  const form = new FormData()
  form.set('file', new File(['abc'], 'a.txt', { type: 'text/plain' }))
  const types = new Set<string | null>()
  for (let i = 0; i < 2; i++) {
    const request = new Request('https://a.test/save', {
      method: 'POST',
      headers: { 'idempotency-key': 'form' },
      body: form,
    })
    types.add(request.headers.get('content-type'))
    expect(await (await handle(request)).text()).toBe('2: 3')
  }
  expect(types.size).toBe(2)
})

test('simultaneous requests share one claim across a slow driver and a 205 has no replay body', async () => {
  const store = memoryKv()
  let runs = 0
  const handle = createHandler({
    manifest: { islands: {}, loader: '' },
    hooks: {
      drivers: {
        kv: {
          ...store,
          async get<T>(key: string) {
            const seen = await store.get<T>(key)
            await Bun.sleep(20)
            return seen
          },
        },
      },
    },
    routes: [
      {
        id: '/save',
        pattern: '/save',
        layouts: [],
        endpoint: {
          idempotent: {},
          POST: () => {
            runs++
            return new Response(null, { status: 205 })
          },
        },
      },
    ],
  })
  const send = () =>
    handle(
      new Request('http://localhost/save', {
        method: 'POST',
        headers: { 'idempotency-key': 'one' },
      }),
    )
  const both = await Promise.all([send(), send()])
  expect(runs).toBe(1)
  expect(both.map((r) => r.status).sort()).toEqual([205, 409])
  const again = await send()
  expect(again.status).toBe(205)
  expect(again.body).toBeNull()
  expect(runs).toBe(1)
})

test('a store in memory keeps no more keys than the plugin has room for', async () => {
  let runs = 0
  const full = mock(() => {})
  const handle = createHandler({
    routes: [
      {
        id: '/save',
        pattern: '/save',
        layouts: [],
        endpoint: { idempotent: {}, POST: () => Response.json(++runs) },
      },
    ],
    manifest: { islands: {}, loader: '' },
    builtins: {
      idempotency: { ...idempotencyCode, keys: { ...idempotencyCode.keys, entries: 1, full } },
    },
  })
  const send = async (key: string): Promise<unknown> => {
    const headers = { 'idempotency-key': key }
    return (await handle(new Request('http://localhost/save', { method: 'POST', headers }))).json()
  }
  // The second key takes the place of the first, which is a new request then.
  expect([await send('a'), await send('a'), await send('b'), await send('a')]).toEqual([1, 1, 2, 3])
  expect(full).toHaveBeenCalledTimes(1)
})

test('event streams are returned immediately and never buffered for replay', async () => {
  let reads = 0
  const handle = createHandler({
    manifest: { islands: {}, loader: '' },
    routes: [
      {
        id: '/events',
        pattern: '/events',
        layouts: [],
        endpoint: {
          idempotent: {},
          POST: () =>
            new Response(
              new ReadableStream<Uint8Array>(
                {
                  pull(controller) {
                    reads++
                    controller.enqueue(new TextEncoder().encode('data: 1\n\n'))
                    controller.close()
                  },
                },
                { highWaterMark: 0 },
              ),
              { headers: { 'content-type': 'text/event-stream; charset=utf-8' } },
            ),
        },
      },
    ],
  })
  const send = () =>
    handle(
      new Request('http://localhost/events', {
        method: 'POST',
        headers: { 'idempotency-key': 'event' },
      }),
    )
  const first = await send()
  expect(reads).toBe(0)
  expect(await first.text()).toBe('data: 1\n\n')
  expect((await send()).status).toBe(409)
})

test('a completed write that redirects is replayed', async () => {
  let writes = 0
  const handle = createHandler({
    manifest: { islands: {}, loader: '' },
    routes: [
      {
        id: 'go',
        pattern: '/go',
        layouts: [],
        endpoint: {
          idempotent: { ttl: 60 },
          POST: () => {
            writes++
            throw new Response(null, { status: 303, headers: { location: '/ok' } })
          },
        },
      },
    ],
  })
  for (let n = 0; n < 2; n++) {
    const response = await handle(
      new Request('http://localhost/go', {
        method: 'POST',
        headers: { 'idempotency-key': 'go-once' },
      }),
    )
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe('/ok')
  }
  expect(writes).toBe(1)
})

describe('a request that is refused takes no key', () => {
  /** An endpoint that gives each of `first` in turn, and takes the order after them. */
  const shop = (...first: (() => Response)[]) => {
    const kv = memoryKv()
    let runs = 0
    const handle = createHandler({
      manifest: { islands: {}, loader: '' },
      hooks: { drivers: { kv } },
      routes: [
        {
          id: '/orders',
          pattern: '/orders',
          layouts: [],
          endpoint: {
            idempotent: {},
            POST: async (ctx) => {
              const { item } = await ctx.request.json()
              return first[runs++]?.() ?? Response.json({ item, runs }, { status: 201 })
            },
          },
        },
      ],
    })
    const order = async (item: string) => {
      const res = await handle(
        new Request('http://localhost/orders', {
          method: 'POST',
          headers: { 'idempotency-key': 'k', 'content-type': 'application/json' },
          body: JSON.stringify({ item }),
        }),
      )
      return [res.status, res.headers.get('idempotency-replayed')]
    }
    return { handle, order, kept: () => kv.get('fyrqo:idem-run:/orders::k') }
  }

  test.each<[string, number, () => Response]>([
    [
      'thrown',
      402,
      () => {
        throw error(402, 'Declined')
      },
    ],
    ['returned', 422, () => Response.json({ stock: 0 }, { status: 422 })],
  ])('%s: the next request with the key runs, also a corrected one', async (_, status, refuse) => {
    const { order, kept } = shop(refuse, refuse)
    expect(await order('lamp')).toEqual([status, null])
    expect(await kept()).toBeNull()
    expect(await order('lamp')).toEqual([status, null])
    expect(await order('chair')).toEqual([201, null])
    expect(await order('chair')).toEqual([201, 'true'])
    expect(await order('lamp')).toEqual([422, null])
  })

  test('the typed client gets past an endpoint that is busy at first', async () => {
    const busy = (): never => {
      throw error(429, 'Busy')
    }
    const { handle } = shop(busy, () => new Response('Too early', { status: 425 }))
    const placeOrder = contract({
      method: 'POST',
      path: '/orders',
      body: s.object({ item: s.string() }),
      responses: { 201: s.object({ item: s.string(), runs: s.number() }) },
    })
    const api = createClient<Record<never, never>>({
      baseUrl: 'http://localhost',
      fetch: Object.assign(
        async (url: string | URL | Request, init?: RequestInit) => handle(new Request(url, init)),
        { preconnect: () => {} },
      ),
      retry: backoff({ delay: 1 }),
    })
    const headers = { 'Idempotency-Key': '"k"' }
    const placed = { item: 'lamp', runs: 3 }
    expect(await api.call(placeOrder, { body: { item: 'lamp' }, headers })).toEqual(placed)
    expect(await api.call(placeOrder, { body: { item: 'lamp' }, headers })).toEqual(placed)
  })
})
