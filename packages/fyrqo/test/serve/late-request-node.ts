// Runs in real Node: a request of its host, which is made into Node's own when something needs it, is what that one is.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'

/** Node's own class, before the host puts its own in its place. */
const Native = globalThis.Request
const { toRequest } = await import('../../src/serve/hosts/node.ts')
const { readdressed } = await import('../../src/serve/proxy.ts')
const { sentHeader } = await import('../../src/config/http.ts')
const { bodyInput } = await import('../../src/server/rules.ts')

interface Case {
  method: string
  headers: [string, string][]
  body?: string | Uint8Array<ArrayBuffer>
}
const HEADERS: [string, string][] = [
  ['Host', 'a.test'],
  ['Accept', 'text/html'],
  ['X-Two', 'a'],
  ['x-two', 'b'],
  ['Cookie', 'a=1'],
]
const typed = (type: string): [string, string][] => [...HEADERS, ['Content-Type', type]]
const CASES: Case[] = [
  { method: 'GET', headers: HEADERS },
  { method: 'HEAD', headers: [['host', 'a.test']] },
  { method: 'POST', headers: typed('application/json'), body: '{"a":["é"]}' },
  { method: 'PUT', headers: typed('application/x-www-form-urlencoded'), body: 'a=1&b=2' },
  { method: 'post', headers: typed('text/plain'), body: 'not json' },
  { method: 'PATCH', headers: HEADERS, body: '' },
  { method: 'patch', headers: HEADERS, body: 'x' },
  { method: 'POST', headers: typed('application/json'), body: '\ufeff{"a":1}' },
  {
    method: 'POST',
    headers: typed('text/plain'),
    body: new Uint8Array([0xef, 0xbb, 0xbf, 0xc3, 0x28, 0]),
  },
  { method: 'M-SEARCH', headers: HEADERS, body: 'x' },
]
const URL_ = 'http://a.test/a/b?c=d'

/** The request as the host makes it, and what leaves. */
function late({ method, headers, body }: Case): { request: Request; leave: () => void } {
  const req = Object.assign(Readable.from(body ? [Buffer.from(body)] : []), {
    method,
    url: '/a/b?c=d',
    headers: { host: 'a.test' },
    rawHeaders: headers.flat(),
    socket: { on() {}, once() {}, off() {} },
    complete: true,
  })
  const made = toRequest(req as never, new Readable() as never)
  assert.ok(made)
  return { request: made.request, leave: () => void req.emit('aborted') }
}
function native({ method, headers, body }: Case): { request: Request; leave: () => void } {
  const visitor = new AbortController()
  const init = { method, headers, signal: visitor.signal }
  const bodyless = /^(?:get|head)$/i.test(method)
  const stream = new Blob([body ?? '']).stream()
  const streamed = { ...init, body: stream, duplex: 'half' }
  return {
    request: new Native(URL_, bodyless ? init : streamed),
    leave: () => visitor.abort(),
  }
}

async function told(run: () => unknown): Promise<unknown> {
  try {
    const value = await run()
    if (value instanceof Blob) return ['blob', value.type, await value.text()]
    if (value instanceof FormData) return ['form', ...value]
    if (value instanceof ArrayBuffer) return ['buffer', ...new Uint8Array(value)]
    if (value instanceof Request) return [...seen(value), await told(() => value.text())]
    return value
  } catch (e) {
    return e instanceof Error ? ['throws', e.name, e.message, Reflect.get(e, 'status')] : e
  }
}
/** Every field that Node's own has, except those that are objects. */
const FIELDS = Object.entries(Object.getOwnPropertyDescriptors(Native.prototype))
  .filter(([name, { get }]) => get && !['headers', 'signal', 'body'].includes(name))
  .map(([name]) => name)
assert.ok(FIELDS.length > 10)
const seen = (r: Request): unknown[] => [
  ...FIELDS.map((name) => [name, Reflect.get(r, name)]),
  ['headers', ...r.headers],
  [
    'kinds',
    r.signal instanceof AbortSignal,
    r.signal.aborted,
    r.body === null,
    Object.is(r.headers, r.headers),
  ],
  ['class', r instanceof Native, r instanceof Request, r.constructor === Request, String(r)],
]

const behind = createServer((req, res) => {
  let body = ''
  req.on('data', (piece) => {
    body += piece
  })
  req.on('end', () => {
    const { accept, 'x-two': two, 'x-new': fresh, 'content-type': type } = req.headers
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify([req.method, req.url, accept, two, fresh, type, body]))
  })
}).listen(0, '127.0.0.1')
await new Promise((up) => behind.once('listening', up))
const there = `http://127.0.0.1:${(behind.address() as AddressInfo).port}`

class Own extends Request {
  kind = 'own'
}
type Made = ReturnType<typeof native>
/** What an app may do with a request. */
const uses: Record<string, (made: Made) => unknown> = {
  nothing: ({ request }) => seen(request),
  ...Object.fromEntries(
    (['text', 'json', 'arrayBuffer', 'bytes', 'blob', 'formData'] as const).map((read) => [
      read,
      async ({ request }: Made) => [
        await told(() => request[read]()),
        ...seen(request),
        await told(() => request.text()),
        await told(() => request.clone()),
      ],
    ]),
  ),
  copies: async ({ request, leave }) => {
    const all = [request.clone(), new Request(request.clone()), new Own(request.clone())]
    const out = [...all.map(seen), ...(await Promise.all(all.map((r) => told(() => r.text()))))]
    leave()
    return [...out, ...all.map((r) => r.signal.aborted), request.signal.aborted]
  },
  ...Object.fromEntries(
    (['text', 'json', 'arrayBuffer', 'bytes'] as const).map((read) => [
      `${read}, then the rest`,
      async ({ request }: Made) => {
        const first = told(() => request[read]())
        // While it is being read, and once it is.
        const during = [seen(request), await told(() => request.json())]
        const after = [
          () => new Request(request),
          () => new Request('http://b.test/', request),
          () => new Request(request, { method: 'PUT', body: 'new' }),
          () => request.formData(),
          () => request.body?.getReader().read(),
          () => request.body?.locked,
        ]
        const rest: unknown[] = []
        for (const use of after) rest.push(await told(use))
        return [await first, during, rest, seen(request)]
      },
    ]),
  ),
  'another with it': async ({ request }) => {
    const next = new Request(request, { headers: { 'x-new': '1' } })
    return [seen(next), request.bodyUsed, await told(() => next)]
  },
  'another address': async ({ request }) => {
    const next = new Request('http://b.test/', request)
    return [seen(next), await told(() => next)]
  },
  'another method': ({ request }) => new Request(request, { method: 'DELETE' }),
  'headers changed before and after': async ({ request }) => {
    const { headers } = request
    headers.set('x-new', '1')
    const first = seen(request.clone())
    headers.append('x-two', 'c')
    headers.delete('accept')
    return [first, headers === request.headers, seen(request.clone()), seen(new Request(request))]
  },
  'one header, before and after a change': ({ request }) => {
    const names = ['host', 'accept', 'x-two', 'cookie', 'content-type', 'x-new', 'missing']
    const look = () => names.map((name) => sentHeader(request, name))
    const first = look()
    request.headers.set('accept', 'changed')
    request.headers.append('x-new', '1')
    request.headers.delete('cookie')
    return [first, look()]
  },
  ...Object.fromEntries(
    (['json', 'formData'] as const).map((read) => [
      `${read} as a visitor's mistake`,
      async ({ request }: Made) => {
        bodyInput(request)
        const copy = request.clone()
        return [
          await told(() => request[read]()),
          await told(() => request[read]()),
          await told(() => copy[read]()),
        ]
      },
    ]),
  ),
  sent: async ({ request }) => (await fetch(new Request(`${there}/x?y`, request))).json(),
  'sent as it is': async ({ request }) =>
    // The host's own address is nowhere: what fails, fails alike.
    told(() => fetch(request, { signal: AbortSignal.abort() })),
  'a reader': async ({ request }) => {
    const { body } = request
    const same = body === request.body
    const reader = body?.getReader()
    return [same, request.bodyUsed, (await reader?.read())?.done, await told(() => request.text())]
  },
  'the visitor leaves': async ({ request, leave }) => {
    const heard = new Promise((done) =>
      request.signal.addEventListener('abort', () => done(request.signal.reason.name)),
    )
    leave()
    return [await heard, request.signal.aborted, seen(request)]
  },
  'its own fields': ({ request }) => {
    Object.defineProperties(request, { json: { value: async () => 'own', configurable: true } })
    return request.json()
  },
}

for (const of of CASES)
  for (const [name, use] of Object.entries(uses)) {
    const [ours, theirs] = await Promise.all([
      told(() => use(late(of))),
      told(() => use(native(of))),
    ])
    assert.deepEqual(ours, theirs, `${name}: ${of.method} ${of.body}`)
  }

// Behind a proxy: the same request for the address that the visitor asked for.
const before: ((request: Request) => void)[] = [
  () => {},
  (request) => void request.body,
  (request) => request.headers.set('x-new', '1'),
  (request) => void request.text(),
]
for (const of of CASES)
  for (const use of before) {
    const [ours, theirs] = [late(of).request, native(of).request]
    use(ours)
    use(theirs)
    const url = new URL('https://b.test/a/b?c=d')
    const all = (make: () => Request) =>
      told(async () => {
        const made = make()
        return [seen(made), await made.text()]
      })
    assert.deepEqual(
      await all(() => readdressed(ours, url)),
      await all(() => new Native(url, theirs)),
    )
  }

assert.throws(() => Reflect.construct(Request, []), TypeError)
assert.throws(() => Reflect.apply(Request, undefined, [URL_]), TypeError)
assert.deepEqual([fetch.name, Request.name, Response.name], ['fetch', 'Request', 'Response'])
const reached = await fetch(new URL('/plain', there), { method: 'POST', body: 'b' })
assert.equal((await reached.json())[6], 'b')
behind.close()
