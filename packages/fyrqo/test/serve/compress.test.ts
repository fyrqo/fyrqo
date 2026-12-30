import { afterEach, describe, expect, jest, test } from 'bun:test'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  brotliCompressSync,
  brotliDecompressSync,
  constants,
  createBrotliDecompress,
  createGunzip,
  gunzipSync,
  gzipSync,
} from 'node:zlib'
import type { RequestContext } from '#router'
import { fileAnswers } from '../../src/config/at-once.ts'
import {
  BROTLI_QUALITY,
  BROTLI_QUALITY_STATIC,
  COMPRESS_CACHE_ENTRIES,
  COMPRESS_CACHE_ENTRY_BYTES,
  COMPRESS_COPY_BYTES,
  COMPRESS_COPY_WAIT,
} from '../../src/config/defaults.ts'
import { compressor, negotiate, streamCompress } from '../../src/serve/compress.ts'
import { createServer } from '../../src/serve/server.ts'
import { createHandler } from '../../src/server/handler.ts'
import { json } from '../../src/server/responses.ts'

const big = 'hello fyrqo '.repeat(200)
const req = (accept: string, path = '/page', method = 'GET'): Request =>
  new Request(`http://x${path}`, { method, headers: { 'accept-encoding': accept } })
const res = (
  body: BodyInit | null,
  type = 'text/html',
  extra: Record<string, string> = {},
): Response => new Response(body, { headers: { 'content-type': type, ...extra } })

const bytes = async (r: Response): Promise<Buffer> => Buffer.from(await r.arrayBuffer())
const atQuality = (text: string, quality: number): Buffer =>
  brotliCompressSync(text, { params: { [constants.BROTLI_PARAM_QUALITY]: quality } })

test.each(['br', 'gzip'])(
  'others have their turns while a large answer is compressed: %s',
  async (encoding) => {
    const text = Array.from({ length: 200_000 }, (_, i) => `item ${(i * 7919) % 100_003}`).join()
    // How often others had a turn. A busy machine may give this process none while the threads work, so a few tries
    // count; an answer that is compressed in one go leaves no turns in any of them.
    const attempt = async (): Promise<{ answer: Response; turns: number }> => {
      let turns = 0
      let over = false
      const turn = (): void => {
        turns++
        if (!over) setImmediate(turn)
      }
      setImmediate(turn)
      const answer = await compressor().compress(req(encoding), json(text))
      over = true
      return { answer, turns }
    }
    let { answer, turns } = await attempt()
    for (let more = 4; turns <= 20 && more > 0; more--) ({ answer, turns } = await attempt())
    expect(turns).toBeGreaterThan(20)
    const packed = await bytes(answer)
    const plain = encoding === 'br' ? brotliDecompressSync(packed) : gunzipSync(packed)
    expect(JSON.parse(plain.toString())).toBe(text)
  },
)

describe('negotiation', () => {
  test('prefers higher client quality, using server order for ties', () => {
    const cases: [string, 'br' | 'gzip' | null][] = [
      ['br;q=0.3, gzip', 'gzip'],
      ['br;Q=0, *;q=0.5', 'gzip'],
      ['br;q=0.2, gzip;q=0.4, identity;q=0.8', null],
      ['br;q=1.5, gzip;q=0.4', 'gzip'],
      ['br;q=0.1, *;q=0.8', 'gzip'],
      ['gzip;q=0.5, br;q=0.5', 'br'],
    ]
    for (const [header, expected] of cases) expect(negotiate(header, ['br', 'gzip'])).toBe(expected)
  })
  test('our preference among what the client accepts; q=0 refuses; * matches', () => {
    expect(negotiate('gzip, br', ['br', 'gzip'])).toBe('br')
    expect(negotiate('br;q=0, gzip', ['br', 'gzip'])).toBe('gzip')
    expect(negotiate('*', ['br', 'gzip'])).toBe('br')
    expect(negotiate('*;q=0', ['br', 'gzip'])).toBeNull()
    expect(negotiate('identity', ['br', 'gzip'])).toBeNull()
    expect(negotiate('', ['gzip'])).toBeNull()
    expect(negotiate('br, gzip', ['gzip'])).toBe('gzip')
  })
})

describe('compressor', () => {
  const c = compressor()
  test('no-transform is case insensitive on requests and responses', async () => {
    const request = req('br')
    request.headers.set('cache-control', 'max-age=0, No-Transform')
    const plain = res(big)
    expect(await c.compress(request, plain)).toBe(plain)
    const protectedBody = res(big, 'text/plain', { 'cache-control': 'private, NO-TRANSFORM' })
    expect(await c.compress(req('gzip'), protectedBody)).toBe(protectedBody)
  })
  test('zero cache entries retains no immutable assets, and spends no static quality on them', async () => {
    const uncached = compressor({ cacheEntries: 0, gzipLevel: { dynamic: 1, static: 9 } })
    for (const body of [big, `${big}!`]) {
      const out = await uncached.compress(
        req('gzip', '/_fyrqo/asset.js'),
        res(body, 'text/javascript', { etag: '"same"', 'content-length': String(body.length) }),
      )
      expect(Buffer.from(await out.arrayBuffer())).toEqual(gzipSync(body, { level: 1 }))
    }
  })
  test('brotli and gzip, decodable, with vary and a weakened ETag', async () => {
    const br = await c.compress(req('br, gzip'), res(big, 'text/html', { etag: '"abc"' }))
    expect(br.headers.get('content-encoding')).toBe('br')
    expect(br.headers.get('vary')).toBe('accept-encoding')
    expect(br.headers.get('etag')).toBe('W/"abc"')
    expect(brotliDecompressSync(Buffer.from(await br.arrayBuffer())).toString()).toBe(big)
    const gz = await c.compress(req('gzip'), res(big, 'application/json'))
    expect(gunzipSync(Buffer.from(await gz.arrayBuffer())).toString()).toBe(big)
  })
  test('leaves alone: small, binary, 206, already encoded, no-transform, no accept', async () => {
    const same = async (r: Request, s: Response): Promise<void> => {
      expect((await c.compress(r, s)).headers.get('content-encoding')).toBeNull()
    }
    await same(req('br'), res('tiny', 'text/html', { 'content-length': '4' }))
    await same(req('br'), res(big, 'image/png'))
    for (const method of ['HEAD', 'GET']) {
      const status = method === 'GET' ? 304 : 200
      const answer = await c.compress(
        req('br', '/page', method),
        new Response(null, {
          status,
          headers: { 'content-type': 'text/html', 'content-length': '2400' },
        }),
      )
      expect(answer.body).toBeNull()
      expect(answer.headers.get('content-encoding')).toBe('br')
      expect(answer.headers.get('content-length')).toBeNull()
      expect(answer.headers.get('vary')).toContain('accept-encoding')
    }
    await same(
      req('br'),
      new Response(big, { status: 206, headers: { 'content-type': 'text/html' } }),
    )
    await same(req('br'), res(big, 'text/html', { 'cache-control': 'no-transform' }))
    await same(req('br'), res(big, 'text/html', { 'content-length': '10' }))
    await same(req(''), res(big))
    expect(
      (
        await c.compress(req('br'), res(big, 'text/html', { 'content-encoding': 'gzip' }))
      ).headers.get('content-encoding'),
    ).toBe('gzip')
    expect((await c.compress(req(''), res(big))).headers.get('vary')).toBe('accept-encoding')
    expect((await c.compress(req('br'), res(null))).body).toBeNull()
  })
  test('hashed assets compress once at max quality and are cached', async () => {
    const asset = (body: string): Response => res(body, 'text/javascript', { etag: '"v1"' })
    const one = await c.compress(req('br', '/_fyrqo/x.js'), asset(big))
    const two = await c.compress(req('br', '/_fyrqo/x.js'), asset('ignored because cached'))
    const best = atQuality(big, BROTLI_QUALITY_STATIC)
    expect(await bytes(one)).toEqual(best)
    expect(await bytes(two)).toEqual(best)
  })
  describe('a file outside of the hashed folder', () => {
    const page = (
      tag: string,
      body = big,
      extra?: Record<string, string>,
      name = 'docs/start.html',
    ): Response => {
      const answer = res(body, 'text/html', extra)
      fileAnswers.set(answer, { name, tag })
      return answer
    }
    test('is compressed once per version, at the quality of an answer', async () => {
      const one = compressor()
      const ask = async (answer: Response, path = '/docs/start'): Promise<Buffer> =>
        bytes(await one.compress(req('br', path), answer))
      const made = atQuality(big, BROTLI_QUALITY)
      expect(await ask(page('W/"a-1"'))).toEqual(made)
      expect(await ask(page('W/"a-1"', 'not read'), '/docs/start?again')).toEqual(made)
      const next = `${big}, newer`
      expect(await ask(page('W/"b-2"', next))).toEqual(atQuality(next, BROTLI_QUALITY))
      const own = `${big}, for one visitor`
      const alone = page('W/"a-1"', own, { 'cache-control': 'private' })
      expect(brotliDecompressSync(new Uint8Array(await ask(alone))).toString()).toBe(own)
    })
    test('has its copy in the folder of the server in front, as long as it is kept', async () => {
      const folder = mkdtempSync(join(tmpdir(), 'fyrqo-copies-'))
      try {
        const one = compressor({ cacheEntries: 1 }, folder)
        const holds = async (name: string): Promise<void> => {
          while (readdirSync(folder).join() !== name) await Bun.sleep(1)
        }
        // It would have the name of the copy of `docs/start.html`.
        const like = page('W/"a-1"', `other ${big}`, {}, 'docs!start.html')
        expect((await one.compress(req('br'), like)).headers.get('content-encoding')).toBe('br')
        const sent = await bytes(await one.compress(req('br'), page('W/"a-1"')))
        await holds('docs!start.html.a-1.br')
        expect(sent.equals(readFileSync(join(folder, 'docs!start.html.a-1.br')))).toBe(true)
        expect(brotliDecompressSync(new Uint8Array(sent)).toString()).toBe(big)
        await one.compress(req('gzip'), page('W/"b-2"'))
        await holds('docs!start.html.b-2.gzip')
      } finally {
        rmSync(folder, { recursive: true })
      }
    })
  })
  describe('a file that takes long to compress', () => {
    const script = Array.from(
      { length: 6000 },
      (_, i) => `const v${i} = f(${(i * 7919) % 104_729})`,
    )
    const text = script.join('\n')
    const ask = (one: ReturnType<typeof compressor>, name = 'long') =>
      one.compress(req('br', `/_fyrqo/${name}.js`), res(text, 'text/javascript', { etag: '"v1"' }))
    afterEach(() => {
      jest.useRealTimers()
    })
    test('other requests go on meanwhile', async () => {
      const cold = compressor()
      const order: string[] = []
      const files = ['a', 'b', 'c'].map((name) => ask(cold, name).then(() => order.push('a file')))
      setTimeout(() => order.push('another request'), 0)
      await Promise.all(files)
      expect(order).toEqual(['another request', 'a file', 'a file', 'a file'])
    })
    test('whoever waits too long gets it at the dynamic quality; the copy is for the next', async () => {
      jest.useFakeTimers()
      const cold = compressor()
      const visitors = [ask(cold), ask(cold)]
      jest.advanceTimersByTime(COMPRESS_COPY_WAIT)
      const best = atQuality(text, BROTLI_QUALITY_STATIC)
      for (const visitor of visitors) {
        const got = await bytes(await visitor)
        expect(brotliDecompressSync(got).toString()).toBe(text)
        expect(got.length).toBeGreaterThan(best.length)
      }
      jest.useRealTimers()
      expect(await bytes(await ask(cold))).toEqual(best)
    })
    test('all who wait too long get one copy, and other requests go on while it is made', async () => {
      jest.useFakeTimers()
      const cold = compressor()
      const file = new TextEncoder().encode(text.repeat(10))
      let opened = 0
      const visitors = Array.from({ length: 5 }, () => {
        const body = new ReadableStream<Uint8Array>(
          {
            pull(ctrl) {
              opened++
              ctrl.enqueue(file)
              ctrl.close()
            },
          },
          { highWaterMark: 0 },
        )
        return cold.compress(
          req('br', '/_fyrqo/long.js'),
          res(body, 'text/javascript', { etag: '"v1"' }),
        )
      })
      jest.advanceTimersByTime(COMPRESS_COPY_WAIT)
      jest.useRealTimers()
      const order: string[] = []
      setTimeout(() => order.push('another request'), 0)
      for (const visitor of visitors) {
        const got = await bytes(await visitor)
        order.push('a visitor')
        expect(brotliDecompressSync(got).equals(file)).toBe(true)
        expect(got.length).toBeGreaterThan(atQuality(text.repeat(10), BROTLI_QUALITY_STATIC).length)
      }
      expect(order).toEqual(['another request', ...visitors.map(() => 'a visitor')])
      expect(opened).toBe(1)
    })
    test('a file that cannot be read fails for that visitor, not for those who wait with it', async () => {
      const cold = compressor()
      const gone = new ReadableStream<Uint8Array>({ pull: (ctrl) => ctrl.error(new Error('gone')) })
      const first = cold.compress(
        req('br', '/_fyrqo/long.js'),
        res(gone, 'text/javascript', { etag: '"v1"' }),
      )
      const second = ask(cold)
      await expect(first).rejects.toThrow('gone')
      expect(brotliDecompressSync(await bytes(await second)).toString()).toBe(text)
    })
  })
  test('a very large file is compressed as it is sent, and no copy is kept', async () => {
    const cold = compressor()
    const length = { etag: '"v1"', 'content-length': String(COMPRESS_COPY_BYTES + 1) }
    const large = (body: string) =>
      cold.compress(req('br', '/_fyrqo/data.json'), res(body, 'application/json', length))
    for (const body of [big, `${big}!`])
      expect(brotliDecompressSync(await bytes(await large(body))).toString()).toBe(body)
  })
  test('one copy of a hashed file, however its URL is written and however many ask at once', async () => {
    const shared = compressor()
    const asset = (body: string): Response => res(body, 'text/javascript', { etag: '"v1"' })
    const read = async (r: Response): Promise<string> =>
      brotliDecompressSync(Buffer.from(await r.arrayBuffer())).toString()
    const [first, second] = await Promise.all([
      shared.compress(req('br', '/_fyrqo/x.js'), asset(big)),
      shared.compress(req('br', '/_fyrqo/x.js'), asset(`${big}, compressed again`)),
    ])
    expect(await read(second)).toBe(await read(first))
    for (const path of ['/_fyrqo/x.js?1', '/_fyrqo/x.js?2', '/_fyrqo/%78.js', '/%5Ffyrqo/x.js'])
      expect(await read(await shared.compress(req('br', path), asset('not the copy')))).toBe(big)
  })
  test('copies stay within their memory: the oldest makes room', async () => {
    // Level 0 stores the bytes as they are, so a copy is as large as its file.
    const stored = compressor({ gzipLevel: { static: 0 } })
    const text = 'x'.repeat((COMPRESS_CACHE_ENTRIES * COMPRESS_CACHE_ENTRY_BYTES * 2) / 5)
    const ask = async (name: string, body: string): Promise<number> => {
      const asset = res(body, 'text/javascript', { etag: '"v1"' })
      const out = await stored.compress(req('gzip', `/_fyrqo/${name}.js`), asset)
      return gunzipSync(Buffer.from(await out.arrayBuffer())).length
    }
    for (const name of ['a', 'b', 'c']) expect(await ask(name, text)).toBe(text.length)
    expect(await ask('c', big)).toBe(text.length)
    expect(await ask('a', big)).toBe(big.length)
  })
  test('the cache holds only shareable GET 200s, keyed by their ETag', async () => {
    const fresh = compressor()
    const unzip = async (r: Response): Promise<string> =>
      gunzipSync(Buffer.from(await r.arrayBuffer())).toString()
    const page = (body: string, status: number, extra: Record<string, string> = {}): Response =>
      new Response(body, { status, headers: { 'content-type': 'text/html', ...extra } })
    const asset = `console.log(1)${'/*pad*/'.repeat(200)}`
    const notFound = `<h1>Not found</h1>${'x'.repeat(2000)}`
    // Neither a POST's 404, nor a GET's, nor a private or cookie-setting 200 is kept for the path.
    await fresh.compress(req('gzip', '/_fyrqo/app.js', 'POST'), page(notFound, 404))
    await fresh.compress(req('gzip', '/_fyrqo/app.js'), page(notFound, 404))
    for (const extra of [
      { etag: '"a"', 'set-cookie': 'session=alice' },
      { etag: '"a"', 'cache-control': 'private, max-age=60' },
      { etag: '"a"', 'cache-control': 'no-store' },
      {},
    ])
      await fresh.compress(req('gzip', '/_fyrqo/app.js'), page(`alice ${notFound}`, 200, extra))
    const real = res(asset, 'text/javascript', { etag: '"a"' })
    expect(await unzip(await fresh.compress(req('gzip', '/_fyrqo/app.js'), real))).toBe(asset)
    // A new build of the file (another ETag) is never answered with the old bytes.
    const next = res(`${asset}2`, 'text/javascript', { etag: '"b"' })
    expect(await unzip(await fresh.compress(req('gzip', '/_fyrqo/app.js'), next))).toBe(`${asset}2`)
  })
  test('options: encodings, threshold, types, cache size', async () => {
    const gzOnly = compressor({
      encodings: ['gzip'],
      minBytes: 1,
      types: /^text\/plain/,
      cacheEntries: 1,
    })
    expect(
      (await gzOnly.compress(req('br, gzip'), res('ab', 'text/plain'))).headers.get(
        'content-encoding',
      ),
    ).toBe('gzip')
    expect(
      (await gzOnly.compress(req('br, gzip'), res(big, 'text/html'))).headers.get(
        'content-encoding',
      ),
    ).toBeNull()
    const tagged = (body: string): Response => res(body, 'text/plain', { etag: '"t"' })
    await gzOnly.compress(req('gzip', '/_fyrqo/a.txt'), tagged(big))
    await gzOnly.compress(req('gzip', '/_fyrqo/b.txt'), tagged(big))
    const again = await gzOnly.compress(req('gzip', '/_fyrqo/a.txt'), tagged('fresh'))
    expect(gunzipSync(Buffer.from(await again.arrayBuffer())).toString()).toBe('fresh')
  })
  test('streamed pages are compressed chunk by chunk, not buffered', async () => {
    let push: (s: string) => void = () => {}
    const body = new ReadableStream<Uint8Array>({
      start(ctrl) {
        push = (s) => ctrl.enqueue(new TextEncoder().encode(s))
      },
    })
    const out = await c.compress(req('gzip'), res(body, 'text/html', { 'x-accel-buffering': 'no' }))
    const reader = (out.body as ReadableStream<Uint8Array>).getReader()
    push('<p>shell</p>')
    const first = await reader.read()
    expect(first.value?.byteLength).toBeGreaterThan(0)
    await reader.cancel()
  })
  test('streamCompress stops the source when the client leaves', async () => {
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      start(ctrl) {
        ctrl.enqueue(new TextEncoder().encode('x'))
      },
      cancel() {
        cancelled = true
      },
    })
    const reader = streamCompress(body, 'br').getReader()
    await reader.read()
    await reader.cancel()
    expect(cancelled).toBe(true)
  })
  for (const encoding of ['br', 'gzip'] as const) {
    // A model's answer comes in pieces, and some of them carry no text: its thoughts, why it ended.
    for (const pieces of [
      ['', '', '', 'Hello', ' world'],
      ['Hello', '', '', ' world'],
      ['Hello', ' world', '', ''],
      ['', ''],
      [],
    ])
      test(`${encoding}: each piece of ${JSON.stringify(pieces)} arrives as it comes, and the stream ends`, async () => {
        const source = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>()
        const body = new ReadableStream<Uint8Array>({ start: (ctrl) => source.resolve(ctrl) })
        const plain = encoding === 'br' ? createBrotliDecompress() : createGunzip()
        let text = ''
        plain.on('data', (d) => {
          text += d
        })
        let ended = false
        plain.on('end', () => {
          ended = true
        })
        const all = (async () => {
          for await (const chunk of streamCompress(body, encoding)) plain.write(chunk)
          plain.end()
        })()
        const ctrl = await source.promise
        let sent = ''
        for (const piece of pieces) {
          ctrl.enqueue(new TextEncoder().encode(piece))
          sent += piece
          await until(() => text === sent)
          expect(text).toBe(sent)
        }
        ctrl.close()
        await until(() => ended)
        expect(ended).toBe(true)
        await all
      })
    test(`${encoding}: a source that fails ends the answer with its error`, async () => {
      let n = 0
      const body = new ReadableStream<Uint8Array>({
        pull(ctrl) {
          if (n++ > 1) throw new Error('model gone')
          ctrl.enqueue(new Uint8Array(n))
        },
      })
      const reader = streamCompress(body, encoding).getReader()
      await reader.read()
      const rest = (async () => {
        while (!(await reader.read()).done);
      })()
      await expect(rest).rejects.toThrow('model gone')
    })
    test(`${encoding}: a visitor who leaves ends a source that only gives empty pieces`, async () => {
      const cancelled = Promise.withResolvers<unknown>()
      const body = new ReadableStream<Uint8Array>({
        async pull(ctrl) {
          await Bun.sleep(1)
          ctrl.enqueue(new Uint8Array(0))
        },
        cancel: (reason) => cancelled.resolve(reason),
      })
      const reader = streamCompress(body, encoding).getReader()
      const waiting = reader.read()
      await Bun.sleep(10)
      await reader.cancel('gone')
      expect(await cancelled.promise).toBe('gone')
      expect((await waiting).done).toBe(true)
    })
  }
})

/** Waits until `ready`, one second at the most. */
async function until(ready: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !ready(); i++) await Bun.sleep(5)
}

test('types can be a pattern string (as written into the build)', async () => {
  const c = compressor({ types: '^text/plain' })
  const r = await c.compress(req('br'), res('x'.repeat(2000), 'text/plain'))
  expect(r.headers.get('content-encoding')).toBe('br')
  expect(
    (await c.compress(req('br'), res('x'.repeat(2000), 'text/html'))).headers.get(
      'content-encoding',
    ),
  ).toBeNull()
})

test('a small error goes out as it is', async () => {
  const app = createHandler({ manifest: { islands: {}, loader: '' }, routes: [] })
  const server = createServer(app, { compression: true })
  const answer = await server.fetch(
    new Request('http://x/none', { headers: { 'accept-encoding': 'br' } }),
  )
  expect([answer.status, answer.headers.get('content-encoding')]).toEqual([404, null])
  expect(await answer.json()).toMatchObject({ detail: 'Not found' })
})

test("an app's small answer goes out as it is, whatever adds a header to it", async () => {
  const segments = (id: string) => [{ kind: 'static' as const, value: id.slice(1) }]
  const answer = { n: 1, name: 'Ada' }
  const route = (id: string, GET: (ctx: RequestContext) => Response, rules = {}) => ({
    id,
    pattern: id,
    segments: segments(id),
    layouts: [],
    endpoint: { GET, rules },
  })
  const app = createHandler({
    manifest: { islands: {}, loader: '' },
    hooks: {
      after: [
        ({ ctx, response }) => {
          if (ctx.route.id === '/hook') response.headers.set('x-hook', '1')
        },
      ],
    },
    routes: [
      route('/plain', () => json(answer)),
      route('/limited', () => json(answer), { rateLimit: { limit: 100, window: 60 } }),
      route('/hook', () => json(answer)),
      route('/cookie', (ctx) => {
        ctx.cookies.set('seen', '1')
        return json(answer)
      }),
    ],
  })
  const server = createServer(app, { compression: true, requestId: true })
  using bun = Bun.serve({ port: 0, fetch: (r) => server.fetch(r) })
  for (const path of ['/plain', '/limited', '/hook', '/cookie']) {
    const got = await fetch(new URL(path, bun.url), { headers: { 'accept-encoding': 'br' } })
    const { headers } = got
    expect([
      path,
      got.status,
      headers.get('content-length'),
      headers.get('content-encoding'),
    ]).toEqual([path, 200, '20', null])
    expect(await got.text()).toBe(JSON.stringify(answer))
  }
})
