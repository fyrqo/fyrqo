import { expect, spyOn, test } from 'bun:test'
import { NAVIGATION_KEY } from '#config/keys'
import { createHandler, error, redirect } from '#server'
import fixture from '../../../../crates/fyrqo/tests/fixtures/rpc.json'
import { ApiError, contract, s, unaryRpc } from '../../src/openapi/index.ts'
import { fetch as serverFetch } from '../../src/server/outbound.ts'

const schema = s.object({
  text: s.string(),
  flag: s.boolean(),
  scores: s.array(s.integer()),
  child: s.object({ scale: s.number() }),
})
const spec = contract({
  method: 'POST',
  path: '/test.Echo/Send',
  body: schema,
  responses: { 200: schema },
})
const rpc = unaryRpc(spec, { maxBytes: 1024, maxValues: 32 })
const url = `https://rpc.test${spec.path}`
function request(bytes: number[], type = 'application/proto') {
  return new Request(url, {
    method: 'POST',
    headers: { 'content-type': type, 'connect-protocol-version': '1' },
    body: Uint8Array.from(bytes),
  })
}
const frame = (bytes: number[]) => [0, 0, 0, 0, bytes.length, ...bytes]

test('the portable descriptor preserves names, tags and constraints', () => {
  expect<unknown>(rpc.descriptor).toEqual(fixture.descriptor)
  expect(rpc.proto).toContain('package test;')
  expect(rpc.proto).toContain('rpc Send (SendRequest) returns (SendResponse);')
  expect(rpc.proto).toContain('repeated sint32 scores = 3;')
  expect(rpc.implement((_ctx, value) => value).openapi).toBe(spec)
  const tags = { text: 128, flag: 1, scores: 2, child: 3, 'child.scale': 5 }
  const custom = unaryRpc(spec, { requestTags: tags })
  expect(custom.proto).toContain('optional string text = 128;')
  expect(custom.proto).toContain('optional double scale = 5;')
  for (const requestTags of [
    {},
    { ...tags, flag: 2 },
    { ...tags, text: 19000 },
    { ...tags, other: 99 },
  ]) {
    expect(() => unaryRpc(spec, { requestTags })).toThrow()
  }
  expect(() => unaryRpc(spec, { maxBytes: -1 })).toThrow()
  expect(() => unaryRpc({ ...spec, path: '/api/echo/invalid' })).toThrow()
  expect(() =>
    unaryRpc(
      contract({
        method: 'POST',
        path: '/Echo/Send',
        body: s.string(),
        responses: { 200: schema },
      }),
    ),
  ).toThrow()
  // The name of a field in Protobuf begins with a letter.
  expect(() =>
    unaryRpc(
      contract({
        method: 'POST',
        path: spec.path,
        body: s.object({ ['__proto__']: s.object({ a: s.string() }) }),
        responses: { 200: schema },
      }),
    ),
  ).toThrow('Invalid RPC field __proto__')
})

test('Connect accepts packed arrays and skips new fields, output matches Rust byte for byte', async () => {
  const response = await rpc.handle(
    request([
      ...fixture.packed,
      34,
      0,
      91,
      99,
      8,
      1,
      100,
      92,
      88,
      1,
      98,
      1,
      0,
      105,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      117,
      0,
      0,
      0,
      0,
    ]),
    (v) => {
      expect(v).toEqual(fixture.value)
      return v
    },
  )
  expect(response.status).toBe(200)
  expect([...new Uint8Array(await response.arrayBuffer())]).toEqual(fixture.unpacked)
  const json = await rpc.handle(
    request(
      [...new TextEncoder().encode(JSON.stringify(fixture.value))],
      'application/json; charset=utf-8',
    ),
    (v) => v,
  )
  expect(await json.json()).toEqual(fixture.value)
  expect((await rpc.handle(request([], 'text/plain'), (v) => v)).status).toBe(415)
  expect((await rpc.handle(new Request(url), (v) => v)).status).toBe(405)
  const missing = request(fixture.packed)
  missing.headers.delete('connect-protocol-version')
  expect((await rpc.handle(missing, (v) => v)).status).toBe(400)
})

test('typed caller sends an explicit Connect request, handles negative limits and Unicode', async () => {
  const call = {
    fetch: (req: Request) => {
      expect(req.url).toBe(url)
      expect(req.headers.get('authorization')).toBe('Bearer example')
      // Workers make no request with `error`.
      expect(req.redirect).toBe('manual')
      return rpc.handle(req, async (v) => v)
    },
    headers: { authorization: 'Bearer example' },
  }
  for (const scores of [[], [-2147483648, 2147483647]]) {
    const value = { ...fixture.value, flag: false, text: '🚀', scores }
    expect(await rpc.call(url, value, call)).toEqual(value)
  }
  await expect(rpc.call(url, { ...fixture.value, scores: [2147483648] }, call)).rejects.toThrow()
  await expect(
    rpc.call(url, fixture.value, { fetch: async () => new Response(null, { status: 401 }) }),
  ).rejects.toThrow()
})

test('a call that worked lets go of the pages fetched ahead of it', async () => {
  const before = Reflect.get(globalThis, NAVIGATION_KEY)
  let dropped = 0
  Reflect.set(globalThis, NAVIGATION_KEY, { drop: () => dropped++ })
  try {
    await rpc.call(url, fixture.value, { fetch: (r) => rpc.handle(r, (v) => v) })
    expect(dropped).toBe(1)
    const refused = async () => new Response(null, { status: 401 })
    await expect(rpc.call(url, fixture.value, { fetch: refused })).rejects.toThrow()
    expect(dropped).toBe(1)
  } finally {
    Reflect.set(globalThis, NAVIGATION_KEY, before)
  }
})

test('a redirect fails the call, through the fetch of server code too', async () => {
  const asked: string[] = []
  const site = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(req) {
      asked.push(new URL(req.url).pathname)
      return new Response(null, { status: 303, headers: { location: '/elsewhere' } })
    },
  })
  const origin = `http://127.0.0.1:${site.port}`
  try {
    for (const send of [fetch, serverFetch])
      await expect(rpc.call(origin, fixture.value, { fetch: send })).rejects.toThrow()
    expect(asked).toEqual([spec.path, spec.path])
  } finally {
    site.stop(true)
  }
})

test('rejects malformed, truncated, oversized and compressed input before invoking the handler', async () => {
  let calls = 0
  function echo(v: typeof fixture.value) {
    calls++
    return v
  }
  for (const bytes of [[], ...fixture.malformed])
    expect((await rpc.handle(request(bytes), echo)).status).toBe(400)
  const grpc = (data: number[]) => rpc.handle(request(data, 'application/grpc+proto'), echo)
  for (const data of [[], [0, 0, 0, 0, 99], [2, 0, 0, 0, 0], [...frame(fixture.packed), 0]]) {
    expect((await grpc(data)).headers.get('grpc-status')).toBe('3')
  }
  expect((await grpc([1, 0, 0, 0, 0])).headers.get('grpc-status')).toBe('12')
  const compressed = request(fixture.packed)
  compressed.headers.set('content-encoding', 'gzip')
  expect((await rpc.handle(compressed, echo)).status).toBe(501)
  expect((await rpc.handle(request([...new Uint8Array(1025)]), echo)).status).toBe(429)
  expect(
    (await unaryRpc(spec, { maxValues: 4 }).handle(request(fixture.packed), echo)).status,
  ).toBe(429)
  expect(calls).toBe(0)
})

test('gRPC success has exactly one uncompressed frame, application errors never leak', async () => {
  const send = () => request(frame(fixture.packed), 'application/grpc')
  const response = await rpc.handle(send(), (v) => v)
  expect(response.headers.get('grpc-status')).toBe('0')
  expect([...new Uint8Array(await response.arrayBuffer())]).toEqual(frame(fixture.unpacked))
  const failure = await rpc.handle(send(), () => {
    throw new Error('private')
  })
  expect(failure.body).toBeNull()
  expect(failure.headers.get('grpc-status')).toBe('13')
  expect(failure.headers.get('grpc-message')).toBe('internal')
  const tooLarge = await rpc.handle(send(), (v) => ({ ...v, text: 'a'.repeat(1500) }))
  expect(tooLarge.headers.get('grpc-status')).toBe('8')
})

test('Connect JSON cannot leak extra fields from a service object', async () => {
  const bytes = [...new TextEncoder().encode(JSON.stringify(fixture.value))]
  const answer = await rpc.handle(request(bytes, 'application/json'), (v) => ({
    ...v,
    privateNote: 'secret',
  }))
  expect(answer.status).toBe(500)
  expect(await answer.text()).not.toContain('secret')
})

test('Connect defaults omitted repeated values and reports unexpected handler failures', async () => {
  const { text, flag, child } = fixture.value
  const data = Array.from(new TextEncoder().encode(JSON.stringify({ text, flag, child })))
  const reply = await rpc.handle(request(data, 'application/json'), (v) => v)
  expect(await reply.json()).toMatchObject({ scores: [] })
  const error = new Error('sensitive')
  const reported: unknown[] = []
  const handle = createHandler({
    manifest: { loader: '', islands: {} },
    hooks: {
      handleError(e) {
        reported.push(e.error)
      },
    },
    routes: [
      {
        id: 'rpc',
        pattern: spec.path,
        layouts: [],
        endpoint: {
          POST: rpc.implement(() => {
            throw error
          }),
        },
      },
    ],
  })
  const failure = await handle(request(data, 'application/json'))
  expect(failure.status).toBe(500)
  expect(await failure.text()).not.toContain(error.message)
  expect(reported).toEqual([error])
})

test('an answer the handler returns is a failure, not an empty message', async () => {
  const none = s.object({})
  const { handle } = unaryRpc(
    contract({ method: 'POST', path: '/test.Notes/Clear', body: none, responses: { 200: none } }),
  )
  const clear = (answer: () => object) =>
    handle(request([...new TextEncoder().encode('{}')], 'application/json'), answer)
  expect(await (await clear(() => ({}))).json()).toEqual({})
  const log = spyOn(console, 'error').mockImplementation(() => {})
  const refused = await clear(() => redirect('/login'))
  expect(refused.status).toBe(500)
  expect(await refused.json()).toEqual({ code: 'internal', message: 'internal' })
  log.mockRestore()
})

test("the handler's error() answers the caller with a code and its message, a 5xx is a failure", async () => {
  const log = spyOn(console, 'error').mockImplementation(() => {})
  for (const { status, message, http, wire, header, body } of fixture.refusals) {
    const refuse = () => {
      throw error(status, message)
    }
    const connect = await rpc.handle(request(fixture.packed), refuse)
    expect([connect.status, await connect.text()]).toEqual([http, body])
    const grpc = await rpc.handle(request(frame(fixture.packed), 'application/grpc'), refuse)
    expect(grpc.body).toBeNull()
    expect(grpc.headers.get('grpc-status')).toBe(wire)
    expect(grpc.headers.get('grpc-message')).toBe(header)
    // Only the 503 is reported, once for each of the two.
    expect(log).toHaveBeenCalledTimes(status === 503 ? 2 : 0)
  }
  log.mockRestore()
  // The typed caller throws it.
  const call = rpc.call(url, fixture.value, {
    fetch: (r) =>
      rpc.handle(r, () => {
        throw error(404, 'No such order')
      }),
  })
  const failure: unknown = await call.catch((e: unknown) => e)
  expect(failure).toBeInstanceOf(ApiError)
  expect(failure).toMatchObject({
    status: 404,
    message: 'No such order',
    problem: { code: 'not_found', message: 'No such order' },
  })
  const down = async () => new Response('<h1>Bad gateway</h1>', { status: 502 })
  await expect(rpc.call(url, fixture.value, { fetch: down })).rejects.toMatchObject({
    status: 502,
    message: 'Connect request failed (HTTP 502)',
    problem: null,
  })
})
