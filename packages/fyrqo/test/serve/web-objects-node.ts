// Runs in real Node: the web objects that its host makes in a quicker way are what Node's own would be.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'

/** Node's own class, before the host puts the noted one in its place. */
const Native = globalThis.Response
const { toRequest } = await import('../../src/serve/hosts/node.ts')
const { untouchedText } = await import('../../src/serve/hosts/text-response.ts')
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

let compared = 0
for (const text of TEXTS)
  for (const init of INITS) {
    for (const [name, use] of Object.entries(uses)) {
      const [own, node] = await Promise.all([
        told(() => use(new Response(text, init))),
        told(() => use(new Native(text, init))),
      ])
      assert.deepEqual(own, node, `${name}: ${text.slice(0, 9)} ${JSON.stringify(init)}`)
      compared++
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

/** The address by the setters of `URL`, one part after the other. */
function byParts(host: string, target: string): string {
  const url = new URL(`http://${host}/`)
  let t = target.split('#')[0] ?? ''
  if (!t.startsWith('/')) t = URL.canParse(t) ? new URL(t).pathname + new URL(t).search : '/'
  const q = t.indexOf('?')
  url.pathname = q < 0 ? t : t.slice(0, q)
  url.search = q < 0 ? '' : t.slice(q)
  return url.href
}
function address(host: string, url: string): string | undefined {
  const [req, res] = [new EventEmitter(), new EventEmitter()]
  Object.assign(req, {
    method: 'GET',
    url,
    headers: { host },
    rawHeaders: ['host', host],
    socket: {},
  })
  return toRequest(req as never, res as never)?.request.url
}
const PARTS = [
  '/',
  '//',
  'a',
  'b.c',
  '.',
  '..',
  '%2e',
  '%41',
  '?',
  '#',
  '&',
  '=',
  ' ',
  '"',
  "'",
  '<',
  '\\',
  '@',
  ':',
  ';',
  '|',
  '{',
  '^',
  '`',
  '~',
  '\u00e9',
  '\u00ff',
  'evil.example',
  '*',
  '%',
  '%zz',
  '[',
  ']',
  '!',
  '$',
  '(',
  '\u0001',
  '\t',
  '+',
  ',',
]
let seed = 7
const pick = <T>(of: readonly T[]): T => {
  seed = (seed * 1103515245 + 12345) % 2147483648
  return of[Math.floor((seed / 2147483648) * of.length)] as T
}
const HOSTS = [
  'localhost',
  'a.test:80',
  'a.test:8080',
  'A.Test',
  '127.0.0.1:3000',
  '[::1]:3000',
  '127.1',
]
for (let i = 0; i < 150_000; i++) {
  const host = pick(HOSTS)
  const target = (i % 9 ? '/' : '') + Array.from({ length: i % 7 }, () => pick(PARTS)).join('')
  assert.equal(address(host, target), byParts(host, target), `${host} ${target}`)
}
for (const target of [
  '*',
  '',
  'http://evil.example/a?b',
  '//evil.example/a',
  '/a?',
  '/a?#b',
  '/a#b',
])
  assert.equal(address('a.test', target), byParts('a.test', target), target)
for (const host of ['a b', 'a/b', 'a@b', 'a,b', 'a:99999', '', 'a?b', 'a#b'])
  assert.equal(address(host, '/a'), undefined, host)
assert.ok(compared > 1000)
