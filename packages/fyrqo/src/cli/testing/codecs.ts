/**
 * `codecConformance` in `fyrqo/test/drivers` (RFC 0031 §6): what a body codec must do, checked through a real
 * request handler that has it in `codecs`: a round trip, a decode error that answers 400 and says why, `Accept`
 * negotiation (q values and any type), and a 415 for a type nobody reads where a route declares a body. The Rust
 * runtime's `fyrqo::codec::conformance` runs checks of the same names on a Rust codec.
 */
import type { ConformanceCheck, Make } from '#data/conformance'
import { route } from '#openapi'
import type { EndpointModule, RouteDef } from '#router'
import type { Codec } from '#router/codecs'
import { createHandler } from '#server'

export interface CodecConformanceOptions {
  /** Values the codec round-trips, each JSON (what `route()` validates): one at least. */
  samples: readonly unknown[]
  /** A body the codec can't decode: `decode` throws an `Error` that says why. */
  invalid: Uint8Array | string
}

/** A type no codec is for: the 415 check sends it. */
const UNKNOWN_TYPE = 'application/x-fyrqo-conformance-unknown'
const JSON_TYPE = 'application/json; charset=utf-8'

const fail = (what: string, message: string): never => {
  throw new Error(`${what}: ${message}`)
}

function same(what: string, actual: unknown, expected: unknown): void {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a !== e) fail(what, `expected ${e}, got ${a}`)
}

const bytes = (body: string | Uint8Array): Uint8Array =>
  typeof body === 'string' ? new TextEncoder().encode(body) : body

/** A handler with the codec: `/echo` declares a body and returns it; `/raw` reads its own; `/one` returns data. */
function server(codec: Codec, sample: unknown): (request: Request) => Promise<Response> {
  const endpoints: [string, EndpointModule][] = [
    ['/echo', { POST: route({ body: {} }, async (_ctx, { body }) => body ?? null) }],
    ['/raw', { POST: async (ctx) => new Response(String((await ctx.request.bytes()).length)) }],
    ['/one', { GET: route({}, async () => sample ?? null) }],
  ]
  const routes: RouteDef[] = endpoints.map(([pattern, endpoint]) => ({
    id: pattern,
    pattern,
    layouts: [],
    endpoint,
  }))
  const manifest = { islands: {}, loader: '', css: { inline: '' } }
  return createHandler({ manifest, routes, hooks: { codecs: [codec] } })
}

const post = (path: string, type: string, body: Uint8Array, accept?: string): Request =>
  new Request(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'content-type': type, ...(accept ? { accept } : {}) },
    body: new Blob([new Uint8Array(body)]),
  })

/** The checks a body codec passes. `for (const c of codecConformance(() => msgpack, { samples, invalid })) test(c.name, c.run)` */
export function codecConformance(
  make: Make<Codec>,
  options: CodecConformanceOptions,
): ConformanceCheck[] {
  const sample = options.samples[0]
  if (sample === undefined) throw new TypeError('codecConformance: give at least one sample')
  const check = (name: string, run: (codec: Codec) => Promise<void>): ConformanceCheck => ({
    name: `codec: ${name}`,
    run: async () => run(await make()),
  })
  return [
    check('round trip', async (codec) => {
      const handle = server(codec, sample)
      for (const value of options.samples) {
        const body = bytes(await codec.encode(value))
        same('decode(encode(value))', await codec.decode(body), value)
        const r = await handle(post('/echo', codec.type, body, codec.type))
        same('the status of a body sent and returned', r.status, 200)
        same('its Content-Type', r.headers.get('content-type'), codec.type)
        same('the value returned', await codec.decode(new Uint8Array(await r.arrayBuffer())), value)
      }
    }),
    check('a body it cannot decode is a 400 that says why', async (codec) => {
      const invalid = bytes(options.invalid)
      let message = ''
      try {
        await codec.decode(invalid)
      } catch (e) {
        message = e instanceof Error ? e.message : ''
      }
      if (!message) fail('decode(invalid)', 'did not throw an Error with a message')
      const r = await server(codec, sample)(post('/echo', codec.type, invalid))
      same('the status', r.status, 400)
      const problem: unknown = await r.json()
      const errors =
        typeof problem === 'object' && problem ? Reflect.get(problem, 'errors') : undefined
      same('the problem', errors, [{ path: '/body', message: `Invalid ${codec.type}: ${message}` }])
    }),
    check('Accept picks the type, by q value; any type is JSON', async (codec) => {
      const handle = server(codec, sample)
      const typeFor = async (accept?: string): Promise<string | null> => {
        const r = await handle(
          new Request('http://localhost/one', { headers: accept ? { accept } : {} }),
        )
        return r.status === 406 ? 'none' : r.headers.get('content-type')
      }
      same('no Accept', await typeFor(), JSON_TYPE)
      same('Accept: */*', await typeFor('*/*'), JSON_TYPE)
      same(`Accept: ${codec.type}`, await typeFor(codec.type), codec.type)
      same(
        'the higher q value',
        await typeFor(`application/json;q=0.5, ${codec.type};q=0.9`),
        codec.type,
      )
      same('the higher q value', await typeFor(`${codec.type};q=0.1, application/json`), JSON_TYPE)
      same('q=0 for every type', await typeFor(`application/json;q=0, ${codec.type};q=0`), 'none')
    }),
    check('a type no codec reads is a 415 only where the route declares a body', async (codec) => {
      const handle = server(codec, sample)
      const body = bytes('<x/>')
      same(
        'a route with a body schema',
        (await handle(post('/echo', UNKNOWN_TYPE, body))).status,
        415,
      )
      const raw = await handle(post('/raw', UNKNOWN_TYPE, body))
      same('an endpoint that reads its own body', [raw.status, await raw.text()], [200, '4'])
    }),
  ]
}
