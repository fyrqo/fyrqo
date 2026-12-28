// Runs in real Node and Deno: a response of a text, which these hosts make in a quicker way, is what their own is.
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'

/** The host's own class, before the noted one takes its place. */
const Native = globalThis.Response
const { noteResponses } = await import('../../src/config/made.ts')
const { hostResponse, textResponse, untouchedText } = await import(
  '../../src/serve/hosts/text-response.ts'
)
noteResponses({ ofText: textResponse })
assert.notEqual(globalThis.Response, Native)

/** What `run` gives or throws, as something that can be compared. */
async function told(run: () => unknown): Promise<unknown> {
  try {
    const value = await run()
    if (value instanceof Blob) return ['blob', value.type, await value.text()]
    if (value instanceof FormData) return ['form', ...value]
    if (value instanceof ArrayBuffer) return ['buffer', ...new Uint8Array(value)]
    if (value instanceof Response) return [...seen(value), await told(() => value.text())]
    return value
  } catch (e) {
    return e instanceof Error ? ['throws', e.name, e.message] : e
  }
}
const seen = (r: Response): unknown[] => [
  ...[r.status, r.statusText, r.ok, r.type, r.url, r.redirected, r.bodyUsed],
  [...r.headers],
  [r instanceof Native, r instanceof Response, r.constructor === Response],
]

const READS = ['text', 'json', 'arrayBuffer', 'bytes', 'blob', 'formData'] as const
const pieces = async (r: Response): Promise<unknown> => {
  const out: number[] = []
  for await (const piece of r.body ?? []) out.push(...piece)
  return [out, r.bodyUsed]
}
/** Its headers read once: Deno 2.9 loses the type of a text when it copies an answer that nobody has asked for them. */
function looked(r: Response): Response {
  r.headers.has('x')
  return r
}
/** What an app may do with an answer. */
const uses: Record<string, (r: Response) => unknown> = {
  nothing: (r) => seen(r),
  ...Object.fromEntries(
    READS.map((read) => [read, async (r: Response) => [await told(() => r[read]()), ...seen(r)]]),
  ),
  twice: async (r) => [await r.text(), await told(() => r.text()), await told(() => r.clone())],
  stream: async (r) => [Object.is(r.body, r.body), r.body?.locked, await pieces(r), ...seen(r)],
  locked: async (r) => [r.body?.getReader() !== undefined, r.bodyUsed, await told(() => r.text())],
  cancelled: async (r) => [await r.body?.cancel(), r.bodyUsed, await told(() => r.text())],
  copies: async (r) => {
    const one = r.clone()
    const two = one.clone()
    return [await told(() => r), await told(() => one), await told(() => two)]
  },
  'a copy after its stream': async (r) => [
    r.body?.locked,
    await told(() => r.clone()),
    await r.text(),
  ],
  'another with its body': (r) => new Native(r.body, r),
  'another with its headers': (r) => new Native('x', r),
  'a header set before': async (r) => {
    r.headers.set('content-type', 'text/csv')
    r.headers.append('x-a', '1')
    return [...seen(r), await told(() => r.clone()), await told(() => r.blob())]
  },
  'its type taken away': async (r) => {
    r.headers.delete('content-type')
    return [...seen(r), await told(() => r.clone()), await told(() => r.blob())]
  },
  'its type changed after its stream': async (r) => {
    const before = r.body?.locked
    r.headers.set('content-type', 'text/csv')
    return [before, await told(() => r.blob())]
  },
}

const TEXTS = [
  '',
  'plain',
  '{"a":[1,"é"]}',
  'a=1&b=%C3%A9',
  'é ☕ \ud800'.repeat(3),
  'x'.repeat(70_000),
]
const TYPES = ['text/html', 'application/x-www-form-urlencoded', 'application/json', '']
const INITS: (ResponseInit | undefined)[] = [
  undefined,
  {},
  ...TYPES.map((type) => ({ headers: { 'content-type': type, 'x-b': 'c' } })),
  {
    headers: [
      ['set-cookie', 'a=1'],
      ['set-cookie', 'b=2'],
    ],
  },
  { headers: new Headers({ 'x-c': 'd' }), status: 201, statusText: 'Made' },
  ...[100, 101, 199, 200, 204, 205, 299, 304, 404, 599, 600, 1000].map((status) => ({ status })),
  { statusText: 'é\n' },
  { headers: { 'bad name': 'x' } },
]

for (const text of TEXTS)
  for (const init of INITS) {
    for (const [name, use] of Object.entries(uses)) {
      const [own, host] = await Promise.all([
        told(() => use(looked(new Response(text, init)))),
        told(() => use(looked(new Native(text, init)))),
      ])
      assert.deepEqual(own, host, `${name}: ${text.slice(0, 9)} ${JSON.stringify(init)}`)
    }
    // Deno gives half a character back as it came where nobody has asked for the stream.
    const whole = Buffer.from(text).toString()
    // As it goes out: before and after something has read a header or asked for the stream.
    for (const look of [() => {}, (r: Response) => [...r.headers], (r: Response) => r.body]) {
      const goesOut = (r: Response): Response => {
        look(r)
        return hostResponse(r)
      }
      assert.deepEqual(
        await told(() => goesOut(new Response(whole, init))),
        await told(() => goesOut(new Native(whole, init))),
      )
    }
    const data = text.length % 2 ? { text } : text
    assert.deepEqual(
      await told(() => Response.json(data, init)),
      await told(() => Native.json(data, init)),
    )
  }
for (const data of [undefined, () => 1, Symbol('s'), null, 0, { toJSON: () => undefined }])
  assert.deepEqual(await told(() => Response.json(data)), await told(() => Native.json(data)))
class Own extends Response {}
assert.ok(new Own('a') instanceof Own)

// Its text goes out without a stream until something asks for one.
const plain = new Response('plain')
assert.equal(untouchedText(plain), 'plain')
assert.equal(untouchedText(new Native('plain')), undefined)
assert.equal(plain.body?.locked, false)
assert.equal(untouchedText(plain), undefined)
assert.equal(untouchedText(Response.json([1])), '[1]')
assert.equal(hostResponse(plain).constructor, Response)
