/**
 * Body codecs (RFC 0031 §6): `codecs` in `src/hooks.ts` read request bodies by `Content-Type` and write the data an
 * endpoint returns by `Accept`. Without them, everything is as before.
 */
import { describe, expect, spyOn, test } from 'bun:test'
import { negotiate } from '#config/http'
import type { EndpointModule, RouteDef } from '#router'
import type { Codec } from '#router/codecs'
import fixture from '../../../../crates/fyrqo/tests/fixtures/negotiation.json'
import { codecConformance } from '../../src/cli/test-drivers.ts'
import { route } from '../../src/openapi/route.ts'
import { s } from '../../src/openapi/schema.ts'
import { createHandler, json } from '../../src/server/index.ts'

/** A tiny codec for the tests: one JSON value per line. */
const ndjson: Codec = {
  type: 'application/x-ndjson',
  decode(body) {
    const lines = new TextDecoder().decode(body).split('\n').filter(Boolean)
    return lines.map((l, i) => {
      try {
        return JSON.parse(l)
      } catch {
        throw new Error(`line ${i + 1} is not JSON`)
      }
    })
  },
  encode(data) {
    return `${(Array.isArray(data) ? data : [data]).map((v) => JSON.stringify(v)).join('\n')}\n`
  },
}

const manifest = { islands: {}, loader: 'LOADER()', css: { inline: '' } }

const Items = s.array(s.object({ n: s.integer() }))

const endpoints: Record<string, EndpointModule> = {
  // A route that declares its body: read with the codecs, validated, and data returned.
  '/items': {
    POST: route({ body: Items }, async (_ctx, { body }) => body.map((i) => ({ n: i.n * 2 }))),
  },
  // A plain endpoint: the body is the handler's to read; data returned is written by Accept.
  '/raw': {
    POST: async (ctx) =>
      new Response(`${ctx.request.headers.get('content-type')}:${await ctx.request.text()}`),
  },
  '/data': { GET: async () => [{ n: 1 }, { n: 2 }] as never },
  '/explicit': { GET: async () => json([{ n: 1 }]) },
  '/nothing': { GET: async () => undefined as never },
}

function app(codecs?: readonly Codec[]): ReturnType<typeof createHandler> {
  const routes: RouteDef[] = Object.entries(endpoints).map(([pattern, endpoint]) => ({
    id: pattern,
    pattern,
    layouts: [],
    endpoint,
  }))
  return createHandler({ manifest, routes, ...(codecs ? { hooks: { codecs } } : {}) })
}

const post = (path: string, type: string, body: string, accept?: string): Request =>
  new Request(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'content-type': type, ...(accept ? { accept } : {}) },
    body,
  })
const get = (path: string, accept?: string): Request =>
  new Request(`http://localhost${path}`, { headers: accept ? { accept } : {} })

describe('negotiation', () => {
  test('the cases both runtimes pass (crates/fyrqo/tests/fixtures/negotiation.json)', () => {
    for (const c of fixture.cases)
      expect([c.accept, negotiate(c.accept, fixture.offered)]).toEqual([c.accept, c.pick])
  })
})

describe('with codecs', () => {
  const handle = app([ndjson])

  test('a body is read by its Content-Type, validated, and the data written by Accept', async () => {
    const r = await handle(post('/items', ndjson.type, '{"n":1}\n{"n":2}\n', ndjson.type))
    expect(r.status).toBe(200)
    expect(r.headers.get('content-type')).toBe('application/x-ndjson')
    expect(r.headers.get('vary')).toContain('Accept')
    expect(await r.text()).toBe('{"n":2}\n{"n":4}\n')
    // The same body as JSON, written as JSON: the built-in types are unchanged.
    const j = await handle(post('/items', 'application/json', '[{"n":3}]'))
    expect(j.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(await j.json()).toEqual([{ n: 6 }])
  })

  test('a body the codec cannot decode is a 400 that says why', async () => {
    const r = await handle(post('/items', ndjson.type, '{"n":1}\nnope\n'))
    expect(r.status).toBe(400)
    expect(r.headers.get('content-type')).toBe('application/problem+json')
    expect(await r.json()).toEqual({
      type: 'about:blank',
      title: 'Bad Request',
      status: 400,
      detail: 'The request is invalid.',
      errors: [{ path: '/body', message: 'Invalid application/x-ndjson: line 2 is not JSON' }],
    })
    // Decoded, then validated by the route's schema as any body is.
    const bad = await handle(post('/items', ndjson.type, '{"n":"x"}\n'))
    expect(bad.status).toBe(400)
  })

  test('Accept: q values, ranges, and none acceptable', async () => {
    const type = async (accept?: string) =>
      (await handle(get('/data', accept))).headers.get('content-type')
    expect(await type()).toBe('application/json; charset=utf-8')
    expect(await type('*/*')).toBe('application/json; charset=utf-8')
    expect(await type('application/json;q=0.5, application/x-ndjson;q=0.9')).toBe(ndjson.type)
    expect(await type('application/x-ndjson;q=0.1, application/json')).toBe(
      'application/json; charset=utf-8',
    )
    const none = await handle(get('/data', 'application/json;q=0, application/x-ndjson;q=0'))
    expect(none.status).toBe(406)
    expect(none.headers.get('vary')).toContain('Accept')
    expect(await none.json()).toEqual({
      type: 'about:blank',
      title: 'Not Acceptable',
      status: 406,
      detail: 'Accept names none of the types sent here: application/json, application/x-ndjson.',
    })
  })

  test('a type no one reads is a 415 only where the route declares a body', async () => {
    const r = await handle(post('/items', 'application/xml', '<items/>'))
    expect(r.status).toBe(415)
    expect(await r.json()).toEqual({
      type: 'about:blank',
      title: 'Unsupported Media Type',
      status: 415,
      detail:
        'Content-Type application/xml is not supported: send application/json, application/x-www-form-urlencoded, multipart/form-data, application/x-ndjson.',
    })
    // A plain endpoint reads its own body, whatever its type.
    const raw = await handle(post('/raw', 'application/xml', '<items/>'))
    expect(await raw.text()).toBe('application/xml:<items/>')
    // Text and bytes stay built in: parsed as JSON for a schema, as before.
    expect((await handle(post('/items', 'text/plain', '[{"n":1}]'))).status).toBe(200)
  })

  test('json() is JSON whatever Accept says; nothing returned is a 204', async () => {
    const r = await handle(get('/explicit', ndjson.type))
    expect(r.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect((await handle(get('/nothing'))).status).toBe(204)
  })
})

describe('without codecs', () => {
  const handle = app()
  test('any type is parsed as JSON for a schema, no 415, and data is no answer', async () => {
    const r = await handle(post('/items', 'application/xml', '<items/>'))
    expect(r.status).toBe(400)
    expect((await r.json()).errors).toEqual([{ path: '/body', message: 'Invalid JSON' }])
    // Nothing writes it by `Accept`: without codecs an endpoint answers with a `Response`.
    const log = spyOn(console, 'error').mockImplementation(() => {})
    expect((await handle(get('/data', 'application/json'))).status).toBe(500)
    expect(String(log.mock.calls[0]?.[1])).toContain('For data, return json(data).')
    log.mockRestore()
  })
})

describe('the codecs are checked', () => {
  test('each needs a media type, decode and encode, and a type once', () => {
    expect(() => app([{ type: 'nope', decode: ndjson.decode, encode: ndjson.encode }])).toThrow(
      'codec #0 in src/hooks.ts is not a { type, decode, encode }',
    )
    expect(() => app([ndjson, { ...ndjson, type: 'Application/X-NDJSON' }])).toThrow(
      'two codecs in src/hooks.ts are for application/x-ndjson',
    )
  })
})

describe('fyrqo/test/drivers: codecConformance', () => {
  for (const c of codecConformance(() => ndjson, {
    samples: [[{ n: 1 }, 'two', null, [3]], [{ deep: { list: [1, 2] } }]],
    invalid: '{"n":1}\nnot json\n',
  }))
    test(c.name, c.run)

  test('a codec that breaks the contract fails, saying how', async () => {
    const lossy: Codec = { ...ndjson, encode: () => '[]\n' }
    const [roundTrip] = codecConformance(() => lossy, { samples: [[1]], invalid: 'x' })
    await expect(roundTrip?.run()).rejects.toThrow('decode(encode(value))')
    const silent: Codec = { ...ndjson, decode: () => [] }
    const [, decodeError] = codecConformance(() => silent, { samples: [[1]], invalid: 'x' })
    await expect(decodeError?.run()).rejects.toThrow('did not throw an Error')
  })
})
