/**
 * JSON bodies at a server in Duoryn (`duoryn-suite.ts`): whatever is strange about one, the answer is the one of the same
 * app without the program. An endpoint that never ends is stopped, however short its body is. And a large body reaches the
 * JavaScript behind it, which may refuse it before it has read all.
 */
import { expect, test } from 'bun:test'
import { createConnection } from 'node:net'

const ROUTE = "import { route, s } from 'fyrqo/openapi'\nimport { json } from 'fyrqo/server'\n"

/** Routes for these tests, all compiled but the two for large bodies. */
export const BODY_FILES = {
  'src/routes/api/read/+server.ts': `import { error, type EndpointHandler, json } from 'fyrqo/server'
interface Order { name: string; price: number; parts?: { id: number }[]; note: string | null }
export const POST: EndpointHandler = async ({ request, url }) => {
  if (url.searchParams.has('all')) throw error(400, 'Not all')
  const { name, price, parts = [], note }: Order = await request.json()
  if (price < 0) return json({ wrong: 'price' }, { status: 422 })
  return json({ name, price, count: parts.length, first: parts[0]?.id ?? null, note })
}
export const PUT: EndpointHandler = async (ctx) => {
  const text = await ctx.request.text()
  return json({ size: text.length, start: text.slice(0, 20), lines: text.split('\\n').length })
}
export const PATCH: EndpointHandler = async ({ request }) => json(await request.json())
export const GET: EndpointHandler = async ({ request }) => json({ is: await request.text() })
export const DELETE: EndpointHandler = async ({ request }) => {
  try {
    const { ids } = (await request.json()) as { ids: string[] }
    return json(ids.map((id) => id.toUpperCase()))
  } catch {
    return json({ wrong: 'no list' }, { status: 400 })
  }
}
`,
  'src/routes/api/goods/+server.ts': `${ROUTE}const Goods = s.object({
  name: s.string().min(1),
  price: s.number(),
  count: s.integer().optional(),
  parts: s.array(s.object({ id: s.integer().min(1) })),
})
export const POST = route({ body: Goods }, (_ctx, { body }) =>
  json({
    name: body.name,
    price: body.price,
    minus: body.price === 0 && 1 / body.price < 0,
    count: body.count ?? -1,
    parts: body.parts.map(({ id }) => id),
  }),
)\n`,
  'src/routes/api/forever/+server.ts': `${ROUTE}export const POST = route({ body: s.object({ from: s.integer(), note: s.string() }) }, (_ctx, { body }) => {
  let n = body.from
  while (n >= 0) n = (n + 1) % 1000
  return json(n)
})\n`,
  'src/routes/api/few/+server.ts': `export const rules = { bodyLimit: 1000 }
export const POST = async ({ request }) => new Response(String((await request.text()).length))\n`,
  'src/routes/api/through/+server.ts': `export const POST = ({ request, url }) => {
  if (!url.searchParams.has('count')) return new Response(request.body)
  return new Response(new ReadableStream({
    async start(out) {
      out.enqueue(new TextEncoder().encode('begun '))
      let count = 0
      for await (const piece of request.body) {
        count += piece.length
        await new Promise((go) => setTimeout(go, 2))
      }
      out.enqueue(new TextEncoder().encode(String(count)))
      out.close()
    },
  }))
}\n`,
}

const goods = (more = '', name = '"tea"', price = '2.5', parts = '{"id":1}'): string =>
  `{"name":${name},"price":${price},"parts":[${parts}]${more}}`
const nested = (levels: number): string =>
  goods(`,"more":${'['.repeat(levels)}1${']'.repeat(levels)}`)

/** Bodies by what is strange about them. */
export const STRANGE_BODIES: Record<string, string | Uint8Array<ArrayBuffer>> = {
  nothing: goods(),
  'a count': goods(',"count":3'),
  'a count that is null': goods(',"count":null'),
  'null in a text': goods('', '"null"'),
  'a name twice': goods(',"name":"b"'),
  'a name twice, once escaped': goods(',"\\u006eame":"b"'),
  'an escaped name': '{"n\\u0061me":"tea","price":1,"parts":[]}',
  'a name twice, the last one wrong': goods(',"name":1'),
  'a name twice in what nobody asked for': goods(',"more":{"a":1,"a":2}'),
  __proto__: goods(',"__proto__":{"count":9}'),
  '__proto__ in place of a field': '{"__proto__":{"name":"tea"},"price":1,"parts":[]}',
  constructor: goods(',"constructor":null,"toString":1'),
  '100 levels': nested(100),
  '1e400': goods('', '"tea"', '1e400'),
  '-1e400': goods('', '"tea"', '-1e400'),
  '1e400 in what nobody asked for': goods(',"more":1e400'),
  '1e-400': goods('', '"tea"', '1e-400'),
  '-0': goods('', '"tea"', '-0'),
  '-0.0e5': goods('', '"tea"', '-0.0e5'),
  'a number of many digits': goods('', '"tea"', '123456789012345678901234567890.123456789'),
  'a whole number that is too large': goods('', '"tea"', '1', '{"id":9007199254740993}'),
  'the largest whole number': goods('', '"tea"', '1', '{"id":9007199254740991}'),
  'a whole number with a point': goods('', '"tea"', '1', '{"id":2.0},{"id":3e0}'),
  'a part of a number': goods('', '"tea"', '1', '{"id":1.5}'),
  'a number below the least': goods('', '"tea"', '1', '{"id":1},{"id":0}'),
  '01': goods('', '"tea"', '01'),
  '1.': goods('', '"tea"', '1.'),
  '+1': goods('', '"tea"', '+1'),
  NaN: goods('', '"tea"', 'NaN'),
  'a number as a text': goods('', '"tea"', '"1"'),
  'a pair of halves': goods('', '"\\ud83d\\ude00"'),
  'an end of a line in a text': goods('', '"a\nb"'),
  'an escaped zero': goods('', '"a\\u0000b"'),
  'an unknown escape': goods('', '"\\x"'),
  'an empty name': goods('', '""'),
  'more behind it': `${goods()} x`,
  'a second value behind it': goods() + goods(),
  'blanks around it': ` \n\t${goods()}\r\n `,
  'a strange blank before it': `\u00a0${goods()}`,
  'a mark before it': `\ufeff${goods()}`,
  'two marks before it': `\ufeff\ufeff${goods()}`,
  'only a mark': '\ufeff',
  'no body': '',
  'only blanks': '  \n',
  'a zero behind it': `${goods()}\0`,
  'bytes that are no text': new Uint8Array([
    ...new TextEncoder().encode('{"name":"'),
    0xff,
    0xc3,
    ...new TextEncoder().encode('","price":1,"parts":[]}'),
  ]),
  'a comma too many': goods(','),
  'a list': `[${goods()}]`,
  'null itself': 'null',
  'more than 16 KB': goods(`,"more":"${'m'.repeat(20_000)}"`),
}

/** JavaScript has texts with half of a pair. Duoryn's are UTF-8, which has no form for one: the JavaScript answers. */
export const HALVES: Record<string, string> = {
  'the first half of a pair': goods('', '"\\ud83d"'),
  'the second half of a pair': goods('', '"a\\ude00"'),
  'halves in the wrong order': goods('', '"\\ude00\\ud83d"'),
}

/** Deeper than the Rust server reads. The program does, as JavaScript. */
const DEEP = [200, 400].map(nested)

interface Server {
  url: string
}

/** `both`: the program with what is behind it, and the same app alone. `js`: that one is JavaScript, not Rust. */
export function bodyTests(both: () => { duo: Server; alone: Server }, js: boolean): void {
  test.skipIf(!js)(
    'a strange body has the answer that JavaScript gives',
    async () => {
      const { duo, alone } = both()
      const said = async (
        { url }: Server,
        body: string | Uint8Array<ArrayBuffer>,
        type: string,
      ) => {
        const headers: Record<string, string> = type ? { 'content-type': type } : {}
        const sent = new Blob([body])
        const answer = await fetch(`${url}/api/goods`, { method: 'POST', body: sent, headers })
        return { status: answer.status, body: await answer.text() }
      }
      const statuses = new Set<number>()
      for (const [name, body] of Object.entries(STRANGE_BODIES))
        for (const type of ['application/json', '', 'text/plain', 'application/xml']) {
          const [is, wants] = await Promise.all([said(duo, body, type), said(alone, body, type)])
          expect(is, `${name}, ${type || 'no type'}`).toEqual(wants)
          statuses.add(is.status)
        }
      for (const status of [200, 400]) expect([...statuses]).toContain(status)
      for (const body of DEEP) expect((await said(duo, body, 'application/json')).status).toBe(200)
      for (const [name, body] of Object.entries(HALVES)) {
        const [is, wants] = await Promise.all(
          [duo, alone].map((server) => said(server, body, 'application/json')),
        )
        expect(is, name).toEqual(wants)
        expect(is?.status, name).toBe(200)
      }
    },
    60_000,
  )

  test.skipIf(!js)(
    'an endpoint that reads the body itself gets what JavaScript gets',
    async () => {
      const { duo, alone } = both()
      const good = '{"name":"tea","price":2,"parts":[{"id":4}],"note":null}'
      const bodies = { ...STRANGE_BODIES, ...HALVES, good, list: '{"ids":["a","é"]}', all: '[1]' }
      const asked = async (
        { url }: Server,
        method: string,
        body: string | Uint8Array<ArrayBuffer>,
      ) => {
        const answer = await fetch(`${url}/api/read`, { method, body: new Blob([body]) })
        return { status: answer.status, body: await answer.text() }
      }
      for (const [name, body] of Object.entries(bodies))
        for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
          const [is, wants] = await Promise.all([duo, alone].map((s) => asked(s, method, body)))
          expect(is, `${method} ${name}`).toEqual(wants)
        }
      expect(await asked(duo, 'POST', good)).toEqual({
        status: 200,
        body: '{"name":"tea","price":2,"count":1,"first":4,"note":null}',
      })
      const [is, wants] = await Promise.all(
        [duo, alone].map(async ({ url }) => (await fetch(`${url}/api/read`)).text()),
      )
      expect(is).toBe('{"is":""}')
      expect(is).toBe(wants)
    },
    60_000,
  )

  test('an endpoint that never ends is stopped, also with a short body', async () => {
    const { duo } = both()
    const from = performance.now()
    const note = 'n'.repeat(1000)
    const [endless, quick] = await Promise.all([
      fetch(`${duo.url}/api/forever`, {
        method: 'POST',
        body: JSON.stringify({ from: 1, note }),
        headers: { 'content-type': 'application/json' },
      }),
      fetch(`${duo.url}/api/hello`),
    ])
    expect([endless.status, quick.status]).toEqual([504, 200])
    // `server.limits.requestTimeout` of the suite is 5 seconds.
    expect(performance.now() - from).toBeLessThan(9000)
    expect((await fetch(`${duo.url}/api/hello`)).status).toBe(200)
  }, 30_000)

  test('a large body that the JavaScript refuses early has its answer at once', async () => {
    const { duo } = both()
    const post = async (size: number): Promise<[number, number]> => {
      const from = performance.now()
      const answer = await fetch(`${duo.url}/api/few`, { method: 'POST', body: 'x'.repeat(size) })
      await answer.text()
      return [answer.status, performance.now() - from]
    }
    for (const size of [1000, 1001, 65_000, 200_000, 5_000_000, 10_400_000])
      for (let i = 0; i < 3; i++) {
        const [status, ms] = await post(size)
        expect([size, status]).toEqual([size, size > 1000 ? 413 : 200])
        expect(ms, `${size} bytes`).toBeLessThan(4000)
      }
    // No connection is used again on which a part of a body is missing.
    expect(
      await Promise.all(Array.from({ length: 32 }, () => post(1000).then(([s]) => s))),
    ).toEqual(Array(32).fill(200))
  }, 60_000)

  test('a large body goes on when the answer begins before all of it is read', async () => {
    const { duo } = both()
    for (const size of [1000, 200_000, 5_000_000, 10_000_000]) {
      const sent = { method: 'POST', body: 'abcdefgh'.repeat(size / 8) }
      const [same, count] = await Promise.all(
        ['', '?count'].map((search) =>
          fetch(`${duo.url}/api/through${search}`, sent).then((answer) => answer.text()),
        ),
      )
      expect([size, same === sent.body, count]).toEqual([size, true, `begun ${size}`])
    }
  }, 60_000)

  test('a large body goes on when the JavaScript says 100 first', async () => {
    const { duo } = both()
    const size = 8_000_000
    const socket = createConnection(Number(new URL(duo.url).port), '127.0.0.1')
    const text = await new Promise<string>((resolve) => {
      let got = ''
      const late = setTimeout(() => socket.destroy(), 8000)
      socket.on('data', (data) => {
        got += data
      })
      socket.on('error', () => {})
      socket.on('close', () => {
        clearTimeout(late)
        resolve(got)
      })
      socket.write(
        `POST /api/large HTTP/1.1\r\nhost: a.test\r\nconnection: close\r\nexpect: 100-continue\r\ncontent-length: ${size}\r\n\r\n`,
      )
      socket.write('x'.repeat(size))
    })
    expect(text).toMatch(/^HTTP\/1\.1 200 /m)
    expect(text).toEndWith(String(size))
  }, 30_000)
}
