/**
 * Body codecs (RFC 0031 §6) where they meet the other features, as `crates/fyrqo/tests/codecs_together.rs` checks
 * them on the Rust runtime: `bodyLimit` counts the bytes received before a codec decodes any; a missing credential
 * (401) and a cross-site form (403) are refused before an undecodable body is a 400; with `app.etag` the tag is over
 * the encoded body, and compression wraps it; the plugins run before the body is decoded and their `after` sees the
 * encoded answer; a version picked by `Api-Version` reads and writes with the app's codecs; a client that leaves
 * during a `timeout` race or the `onStart` wait gets a 499, not `handleError`; the response cache keeps one copy per
 * type `Accept` picks; a `route()`'s own `after` sees the encoded answer.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { gunzipSync } from 'node:zlib'
import type { EndpointModule, RouteDef } from '#router'
import type { Codec } from '#router/codecs'
import { pathRules } from '#router/rules'
import { route } from '../../src/openapi/route.ts'
import { s } from '../../src/openapi/schema.ts'
import { compressor } from '../../src/serve/compress.ts'
import { revalidatePath } from '../../src/server/cache.ts'
import { type App, createHandler } from '../../src/server/handler.ts'
import { definePlugin, type Plugin, pluginHost, serverLifecycle } from '../../src/server/plugins.ts'

const NDJSON = 'application/x-ndjson'
const manifest = { islands: {}, loader: '' }

/** One JSON value per line; `decoded` counts its decodes. */
function ndjson(type = NDJSON): Codec & { decoded: number } {
  return {
    type,
    decoded: 0,
    decode(body) {
      this.decoded++
      return new TextDecoder()
        .decode(body)
        .split('\n')
        .filter(Boolean)
        .map((l, i) => {
          try {
            return JSON.parse(l)
          } catch {
            throw new Error(`line ${i + 1} is not JSON`)
          }
        })
    },
    encode(data) {
      return (Array.isArray(data) ? data : [data]).map((v) => `${JSON.stringify(v)}\n`).join('')
    },
  }
}

const Items = s.array(s.object({ n: s.integer() }))

/** `POST <pattern>` declares a body (`body`, with `security`) and returns it as data; `GET` returns two lines. */
function lines(
  pattern: string,
  spec: { body?: typeof Items | ReturnType<typeof s.string>; security?: string[] } = {},
): RouteDef {
  const endpoint: EndpointModule = {
    POST: route(
      { body: spec.body ?? Items, ...(spec.security ? { security: spec.security } : {}) },
      async (_c, { body }) => body,
    ),
    GET: async () => [{ n: 1 }, { n: 2 }] as never,
  }
  return { id: pattern, pattern, layouts: [], endpoint }
}

function app(
  codecs: readonly Codec[],
  extra: Partial<Omit<App, 'routes' | 'manifest'>> = {},
  routes: RouteDef[] = [lines('/items')],
): ReturnType<typeof createHandler> {
  return createHandler({
    manifest,
    routes,
    ...extra,
    hooks: { audit: () => {}, ...extra.hooks, codecs },
  })
}

const post = (path: string, body: BodyInit, headers: Record<string, string> = {}): Request =>
  new Request(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'content-type': NDJSON, ...headers },
    body,
    ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
  } as RequestInit)

const streamOf = (text: string): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start(c) {
      for (let i = 0; i < text.length; i += 4)
        c.enqueue(new TextEncoder().encode(text.slice(i, i + 4)))
      c.close()
    },
  })

describe('bodyLimit', () => {
  test('counts the bytes received: over it a 413, and no codec decodes past it', async () => {
    const codec = ndjson()
    const h = app([codec], { options: { rules: pathRules({ '/items': { bodyLimit: 16 } }) } })
    const long = '{"n":1}\n{"n":2}\n{"n":3}\n'
    const sized = await h(post('/items', long, { 'content-length': String(long.length) }))
    expect(await sized.json()).toMatchObject({ status: 413, detail: 'Payload Too Large' })
    const streamed = await h(post('/items', streamOf(long)))
    expect([streamed.status, streamed.headers.get('connection')]).toEqual([413, 'close'])
    expect(
      (await h(post('/items', '[1]'.repeat(9), { 'content-type': 'application/json' }))).status,
    ).toBe(413)
    expect(codec.decoded).toBe(0)
    const ok = await h(post('/items', '{"n":1}\n', { accept: NDJSON }))
    expect([ok.status, await ok.text()]).toEqual([200, '{"n":1}\n'])
    expect(codec.decoded).toBe(1)
  })
})

describe('what refuses a request on its headers comes before decoding', () => {
  test('a missing credential is a 401, not the 400 of an undecodable body', async () => {
    const codec = ndjson()
    const api = {
      security: { bearer: { type: 'http' as const, scheme: 'bearer' } },
      securityCheck: 'enforce' as const,
    }
    const h = app([codec], { options: { api } }, [lines('/items', { security: ['bearer'] })])
    expect((await h(post('/items', 'nope\n'))).status).toBe(401)
    expect(codec.decoded).toBe(0)
    const bad = await h(post('/items', 'nope\n', { authorization: 'Bearer t' }))
    expect(bad.status).toBe(400)
    expect((await bad.json()).errors).toEqual([
      { path: '/body', message: 'Invalid application/x-ndjson: line 1 is not JSON' },
    ])
  })

  test('a cross-site form is the CSRF 403 before a codec of its type decodes it', async () => {
    const form = ndjson('application/x-www-form-urlencoded')
    const h = app([form])
    const r = await h(
      post('/items', 'nope', {
        'content-type': 'application/x-www-form-urlencoded',
        origin: 'https://elsewhere.test',
      }),
    )
    expect([r.status, form.decoded]).toEqual([403, 0])
  })
})

describe('the encoded answer, ETags and compression', () => {
  test('with app.etag the tag is over the encoded body (the Rust runtime gives the same)', async () => {
    const h = app([ndjson()], { options: { etag: true } })
    const get = (headers: Record<string, string>) =>
      h(new Request('http://localhost/items', { headers }))
    const r = await get({ accept: NDJSON })
    expect([await r.text(), r.headers.get('etag')]).toEqual(['{"n":1}\n{"n":2}\n', 'W/"g-1cd7ea8"'])
    expect((await get({ accept: NDJSON, 'if-none-match': 'W/"g-1cd7ea8"' })).status).toBe(304)
    // JSON has its own tag: the answer differs by Accept.
    expect((await get({})).headers.get('etag')).not.toBe('W/"g-1cd7ea8"')
    // Without app.etag, none.
    expect(
      (
        await app([ndjson()])(
          new Request('http://localhost/items', { headers: { accept: NDJSON } }),
        )
      ).headers.has('etag'),
    ).toBe(false)
  })

  test('a binary body is tagged by its bytes, as html::etag_bytes in Rust', async () => {
    const bytes: Codec = {
      type: 'application/x-bytes',
      decode: (b) => [...b],
      encode: () => new Uint8Array([0x80, 0x81]),
    }
    const h = app([bytes], { options: { etag: true } })
    const r = await h(
      new Request('http://localhost/items', { headers: { accept: 'application/x-bytes' } }),
    )
    expect(r.headers.get('etag')).toBe('W/"2-13qlflm"')
  })

  test("compression wraps the codec's output when server.compression.types names its type", async () => {
    const h = app([ndjson()], { options: { etag: true } })
    const request = new Request('http://localhost/items', {
      headers: { accept: NDJSON, 'accept-encoding': 'gzip' },
    })
    const encoded = await h(request)
    const tag = encoded.headers.get('etag')
    const gz = await compressor({
      types: /^application\/x-ndjson/,
      encodings: ['gzip'],
      minBytes: 0,
    }).compress(request, encoded)
    expect([gz.headers.get('content-encoding'), gz.headers.get('etag')]).toEqual(['gzip', tag])
    expect(new TextDecoder().decode(gunzipSync(new Uint8Array(await gz.arrayBuffer())))).toBe(
      '{"n":1}\n{"n":2}\n',
    )
    // The default types are text and JSON: a codec's own type is the app's to add.
    const plain = await compressor({ minBytes: 0 }).compress(request, await h(request))
    expect(plain.headers.has('content-encoding')).toBe(false)
  })
})

describe('plugins', () => {
  test('run before the body is decoded, and their after sees the encoded answer', async () => {
    for (const refuse of [false, true]) {
      const seen: string[] = []
      const codec = ndjson()
      const watch = definePlugin({
        name: 'watch',
        before: (ctx) => {
          seen.push(`before bodyUsed=${ctx.request.bodyUsed}`)
          return refuse ? Response.json('refused', { status: 403 }) : undefined
        },
        after: ({ response }) => void seen.push(`after ${response.headers.get('content-type')}`),
      })
      const routes = [lines('/items')]
      const host = pluginHost([watch] as readonly Plugin[], routes)
      const h = createHandler({ manifest, routes, plugins: host, hooks: { codecs: [codec] } })
      const r = await h(post('/items', '{"n":1}\n', { accept: NDJSON }))
      if (refuse) {
        expect([r.status, codec.decoded]).toEqual([403, 0])
        expect(seen).toEqual(['before bodyUsed=false', 'after application/json;charset=utf-8'])
      } else {
        expect([r.status, codec.decoded]).toEqual([200, 1])
        expect(seen).toEqual(['before bodyUsed=false', `after ${NDJSON}`])
      }
    }
  })
})

describe('the response cache', () => {
  /** `GET /cached` with `revalidate`: data, counted, so a copy shows which render it is. */
  function cachedApp(codecs?: readonly Codec[]) {
    let renders = 0
    const routes: RouteDef[] = [
      {
        id: '/cached',
        pattern: '/cached',
        layouts: [],
        endpoint: { GET: async () => [{ n: ++renders }] as never, revalidate: 60 },
      },
    ]
    return createHandler({ manifest, routes, ...(codecs ? { hooks: { codecs } } : {}) })
  }
  const get = (h: ReturnType<typeof cachedApp>, accept?: string) =>
    h(new Request('http://localhost/cached', accept ? { headers: { accept } } : {}))
  const seen = async (r: Response) => [
    r.headers.get('content-type'),
    r.headers.get('vary'),
    await r.text(),
  ]
  const asJson = ['application/json; charset=utf-8', 'Accept', '[{"n":1}]']
  const asLines = (n: number) => [NDJSON, 'Accept', `{"n":${n}}\n`]

  test('keeps a copy per type Accept picks: JSON first, then the codec type', async () => {
    const h = cachedApp([ndjson()])
    expect(await seen(await get(h))).toEqual(asJson)
    expect(await seen(await get(h, NDJSON))).toEqual(asLines(2))
    // Each from its own copy now.
    expect(await seen(await get(h, 'application/json'))).toEqual(asJson)
    expect(await seen(await get(h, NDJSON))).toEqual(asLines(2))
  })

  test('the codec type first, then JSON', async () => {
    const h = cachedApp([ndjson()])
    expect(await seen(await get(h, NDJSON))).toEqual(asLines(1))
    expect(await seen(await get(h))).toEqual([
      'application/json; charset=utf-8',
      'Accept',
      '[{"n":2}]',
    ])
    expect(await seen(await get(h, NDJSON))).toEqual(asLines(1))
  })

  test('Accept that names no type is the 406, never a copy; revalidatePath drops every type', async () => {
    const h = cachedApp([ndjson()])
    await get(h, NDJSON)
    // Answered for the request alone (render 2), not from the NDJSON copy.
    expect((await get(h, 'text/html')).status).toBe(406)
    expect(await seen(await get(h, NDJSON))).toEqual(asLines(1))
    await revalidatePath('/cached')
    expect(await seen(await get(h, NDJSON))).toEqual(asLines(3))
  })
})

describe("a route()'s own after (the contract crates/fyrqo/tests/codecs_together.rs checks too)", () => {
  test('sees the encoded answer: its Content-Type and body length', async () => {
    const seen: string[] = []
    const routes: RouteDef[] = [
      {
        id: '/after',
        pattern: '/after',
        layouts: [],
        endpoint: {
          GET: route(
            {
              after: [
                async ({ response }) => {
                  const length = (await response.clone().arrayBuffer()).byteLength
                  seen.push(`${response.status} ${response.headers.get('content-type')} ${length}`)
                },
              ],
            },
            async () => [{ n: 1 }, { n: 2 }],
          ),
        },
      },
    ]
    const h = createHandler({ manifest, routes, hooks: { codecs: [ndjson()] } })
    for (const accept of [NDJSON, 'application/json'])
      await h(new Request('http://localhost/after', { headers: { accept } }))
    expect(seen).toEqual(['200 application/x-ndjson 16', '200 application/json; charset=utf-8 17'])
  })
})

describe('versions', () => {
  test('a version picked by Api-Version reads and writes with the codecs, by its own schema', async () => {
    const api = { version: { header: 'Api-Version', prefix: '', segment: 'v{version}' } }
    const h = app([ndjson()], { options: { api } }, [
      lines('/v1/items', { body: s.string() }),
      lines('/v2/items'),
    ])
    const send = (version: string) =>
      h(post('/items', '{"n":1}\n', { accept: NDJSON, 'api-version': version }))
    const v2 = await send('2')
    expect([v2.status, v2.headers.get('content-type'), await v2.text()]).toEqual([
      200,
      NDJSON,
      '{"n":1}\n',
    ])
    expect(v2.headers.get('vary')).toContain('Accept')
    expect(v2.headers.get('vary')).toContain('Api-Version')
    expect((await send('1')).status).toBe(400)
  })
})

describe('a client that leaves', () => {
  let errors: ReturnType<typeof spyOn>
  beforeEach(() => {
    errors = spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => errors.mockRestore())

  test('during a timeout race: a 499, not handleError, and not the 504', async () => {
    const reported: unknown[] = []
    let entered = (): void => {}
    const inside = new Promise<void>((resolve) => (entered = resolve))
    const waits: RouteDef = {
      id: '/wait',
      pattern: '/wait',
      layouts: [],
      endpoint: {
        // As `await fetch(url, { signal: ctx.request.signal })` rejects when the client leaves.
        GET: (ctx) =>
          new Promise<Response>((_, reject) => {
            ctx.request.signal.addEventListener('abort', () => reject(ctx.request.signal.reason))
            entered()
          }),
      },
    }
    const h = createHandler({
      manifest,
      routes: [waits],
      options: { rules: pathRules({ '/wait': { timeout: 1000 } }) },
      hooks: { handleError: ({ error }) => void reported.push(error) },
    })
    const client = new AbortController()
    const answer = h(new Request('http://localhost/wait', { signal: client.signal }))
    // Inside the race: the handler runs, the timeout's timer is set.
    await inside
    client.abort()
    const r = await answer
    expect([r.status, reported, errors.mock.calls.length]).toEqual([499, [], 0])
  })

  test('during the onStart wait: a 499, and the app runs nothing for it', async () => {
    let started = (): void => {}
    let entered = (): void => {}
    const inside = new Promise<void>((resolve) => (entered = resolve))
    let ran = 0
    const routes: RouteDef[] = [
      {
        id: '/x',
        pattern: '/x',
        layouts: [],
        endpoint: { GET: () => new Response(String(++ran)) },
      },
    ]
    const h = createHandler({
      manifest,
      routes,
      lifecycle: serverLifecycle,
      hooks: {
        onStart: () =>
          new Promise<void>((resolve) => {
            started = resolve
            entered()
          }),
      },
    })
    const client = new AbortController()
    const answer = h(new Request('http://localhost/x', { signal: client.signal }))
    await inside
    client.abort()
    started()
    expect([(await answer).status, ran]).toEqual([499, 0])
    // The next request is answered as ever.
    expect(await (await h(new Request('http://localhost/x'))).text()).toBe('1')
  })
})
