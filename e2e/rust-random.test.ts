/**
 * End-to-end: the same random requests to the TypeScript server and to the Rust server, which have to give the same
 * answers. They go over plain sockets, so that nothing puts an address or a header in order on the way. A difference is
 * shown as the smallest request that has it, with the seed.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { connect } from 'node:net'
import type { Subprocess } from 'bun'
import * as fc from 'fast-check'
import { cargoBin } from '../packages/fyrqo/src/cli/rust.ts'
import { linkFyrqo, projects } from '../packages/fyrqo/test/cli/fixtures/app.ts'
import { type LocalServer, startLocal } from '../scripts/local-server.ts'

const { create, remove } = projects()
const cargo = Bun.which(cargoBin()) !== null
/** `FYRQO_RANDOM_RUNS=50000 bun test e2e/rust-random.test.ts` searches longer. */
const RUNS = Number(process.env.FYRQO_RANDOM_RUNS ?? 1500)

const APP = {
  'package.json': '{"name":"random","private":true}',
  'fyrqo.config.ts': `import { etag } from 'fyrqo/plugins'
export default {
  portable: true,
  rust: { release: false },
  plugins: [etag()],
  rules: {
    '/admin/**': { headers: { 'X-Admin': 'yes' } },
    '/api/rest/keep/**': { headers: { 'X-Keep': 'yes' } },
  },
}
`,
  'public/data.txt': 'one line of this file\n'.repeat(60),
  'src/routes/+page.tsx': 'export default function Home() { return <p>home</p> }\n',
  'src/routes/admin/area/+page.tsx': 'export default function Area() { return <p>area</p> }\n',
  'src/routes/p/[id]/+page.tsx': `import type { PageProps, RequestContext } from 'fyrqo'
export function loader(ctx: RequestContext<'/p/[id]'>) {
  return { id: ctx.params.id, q: ctx.url.searchParams.get('q') ?? '' }
}
export const head = ({ data }: PageProps<'/p/[id]'>) => ({ title: data.q })
export default function Shown({ data }: PageProps<'/p/[id]'>) {
  return <main title={data.q}><h1>{data.id}</h1><p>{data.q}</p><a href={data.q}>x</a></main>
}
`,
  'src/routes/api/echo/[id]/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
export function GET(ctx: RequestContext<'/api/echo/[id]'>) {
  return json({
    id: ctx.params.id,
    path: ctx.path,
    pathname: ctx.url.pathname,
    search: ctx.url.search,
    href: ctx.url.href,
    a: ctx.url.searchParams.get('a'),
    spaced: ctx.url.searchParams.get('b c'),
    unnamed: ctx.url.searchParams.get(''),
    c: ctx.cookies.get('c') ?? null,
    d: ctx.cookies.get('d') ?? null,
    member: ctx.cookies.get('toString') ?? null,
    header: ctx.request.headers.get('x-t'),
  })
}
`,
  'src/routes/api/rest/[...path]/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
export function GET(ctx: RequestContext<'/api/rest/[...path]'>) {
  return json({ rest: ctx.params.path, path: ctx.path, pathname: ctx.url.pathname })
}
`,
  'src/routes/api/json/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
export async function POST(ctx: RequestContext) {
  const got: unknown = await ctx.request.json()
  return json({ got, text: JSON.stringify(got) })
}
`,
  'src/routes/api/form/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
export async function POST(ctx: RequestContext) {
  const form = await ctx.request.formData()
  return json({ a: form.get('a'), spaced: form.get('b c'), unnamed: form.get('') })
}
`,
  'src/routes/api/checked/+server.ts': `import { route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'
export const POST = route(
  {
    query: s.object({ n: s.number().optional(), f: s.boolean().optional() }),
    body: s
      .object({
        name: s.string().min(1).max(5),
        n: s.number().int().optional(),
        list: s.array(s.string()).optional(),
      })
      .strict(),
  },
  async (_ctx, { body, query }) => json({ body, query }),
)
`,
  'src/routes/api/names/+server.ts': `import { route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'
export const POST = route(
  { body: s.object({ ['__proto__']: s.number().max(9), toString: s.string().optional() }) },
  async (_ctx, { body }) => json({ body }),
)
export const PUT = route(
  { body: s.object({ ['__proto__']: s.number().max(9), toString: s.string().optional() }).strict() },
  async (_ctx, { body }) => json({ body }),
)
`,
}

interface Server extends LocalServer<Subprocess> {
  /** What it wrote to its log of errors. */
  readonly errors: string[]
}
let servers: Server[] = []
/** Every one that was started, also when the other could not be built. */
const started: Subprocess[] = []

/** Builds the app with `build`, and starts it with `command`. */
async function serve(build: string[], ...command: string[]): Promise<Server> {
  const cwd = linkFyrqo(create(APP))
  const cli = [process.execPath, 'node_modules/fyrqo/bin/fyrqo.ts', 'build', ...build]
  const built = Bun.spawn(cli, { cwd, stdout: 'pipe', stderr: 'pipe' })
  const said = await Promise.all([built.stdout, built.stderr].map((s) => new Response(s).text()))
  expect(await built.exited, said.join('')).toBe(0)
  const errors: string[] = []
  const server = await startLocal(
    command.join(' '),
    (port) => {
      const env = { ...process.env, NODE_ENV: 'production', PORT: String(port) }
      const proc = Bun.spawn(command, { cwd, env, stdout: 'ignore', stderr: 'pipe' })
      started.push(proc)
      void (async () => {
        for await (const text of proc.stderr.pipeThrough(new TextDecoderStream())) errors.push(text)
      })()
      return proc
    },
    '/',
  )
  return { ...server, errors }
}

beforeAll(async () => {
  if (cargo)
    servers = await Promise.all([
      serve([], process.execPath, 'dist/index.js'),
      serve(['--runtime', 'rust'], 'dist/server/app'),
    ])
}, 900_000)
afterAll(async () => {
  for (const proc of started) {
    proc.kill()
    await proc.exited
  }
  remove()
})

/* ------------------------------------------------------------ requests */

interface Sent {
  readonly method: string
  readonly target: string
  readonly headers: readonly (readonly [string, string])[]
  readonly body?: string
}

const one = (...texts: string[]): fc.Arbitrary<string> => fc.constantFrom(...texts)
/** Texts of up to `max` of these pieces. */
const made = (max: number, ...pieces: string[]): fc.Arbitrary<string> =>
  fc.array(one(...pieces), { maxLength: max }).map((all) => all.join(''))

/*
 * Without what no browser sends and the parsers of the hosts answer in ways of their own: `<`, `>`, `"`, a backtick and
 * `#` in an address as they are, and a control character in a header.
 */
const SEGMENT = made(
  4,
  ...'a B 1 . .. %2e %2E%2e %2F %2f %5C %00 %0a %20 % %zz %C3%BC %c3 %ff %F0%9F%8E%89 %ED%A0%80'.split(
    ' ',
  ),
  ..."+ ; = & @ : ~ ! ' ( ) * , $ | ^ { } [ ] - _ %25 %2525 %3F %23 %3f %7E %41 \\".split(' '),
)
const VALUE = made(
  5,
  ...'a b 1 = & && + %20 %26 %3D % %z %C3%BC %c3 %ff %00 / ? : @ %F0%9F%8E%89 %ED%A0%80'.split(' '),
  ..."%E2%80%A8 %3C%2Fscript%3E %3C!-- %3Cb%3E %22 ' \\ | ^ { } [ ] ~ ; javascript: %0a %0d".split(
    ' ',
  ),
)
const NAME = one(
  ...'a= b+c= b%20c= = a q= %61= n= f=true n=1e3 n=0x10 n=-0 n=+1 n=1. n=%201 n=Infinity'.split(
    ' ',
  ),
)
const PAIRS = fc
  .array(fc.tuple(NAME, VALUE), { maxLength: 3 })
  .map((all) => all.map(([name, value]) => `${name}${value}`).join('&'))
const QUERY = fc.oneof(
  fc.constant(''),
  PAIRS.map((pairs) => `?${pairs}`),
)
/** Latin-1, as a header has it. */
const HEADER = made(
  8,
  ...[
    'a',
    'b',
    ' ',
    '\t',
    '=',
    ';',
    ',',
    '"',
    '\\',
    '%20',
    '%',
    '%zz',
    '%C3%BC',
    '\u00fc',
    '\u00ff',
  ],
  ...['c=', 'c=1', 'toString=', '__proto__=x', '; ', ', ', '$', '(', '{'],
).map((text) => text.trim())
const COOKIES = fc
  .array(
    fc.tuple(
      one('c', ' c ', 'd', 'toString', '__proto__', 'constructor', '', '"c"', '\u00fc', 'C'),
      one('=', '', ' = '),
      HEADER,
      one(';', '; ', ';;', ' ;', ','),
    ),
    { maxLength: 4 },
  )
  .map((all) => all.flat().join('').trim())
const POSITION = one(
  ...['0', '1', '5', '99', '1319', '1320', '1321', '00', '-1', '+1', '1e1', ' 2', '', 'x'],
  ...['99999999999999999999', '18446744073709551616', '9007199254740993'],
)
const RANGE = fc
  .tuple(
    one('bytes=', 'Bytes=', 'items=', 'bytes', ''),
    POSITION,
    one('-', '', ' - ', '--'),
    POSITION,
  )
  .chain((parts) => one('', ',', ',1-2').map((end) => [...parts, end].join('')))
const ACCEPT = fc
  .array(
    fc.tuple(
      one(
        ...['text/html', 'application/json', '*/*', 'text/*', 'application/problem+json'],
        ...['application/*', 'TEXT/HTML', 'x', ''],
      ),
      one(
        '',
        ';q=0',
        ';q=0.5',
        '; q=1',
        ';q=1.5',
        ';q=x',
        ';Q=0.1',
        ';a="b,c"',
        ';q=0.0001',
        ';q=',
      ),
    ),
    { maxLength: 4 },
  )
  .map((all) => all.map((parts) => parts.join('')).join(', '))
/** Pieces of JSON, right and wrong. Without `1e400` and half a surrogate pair, which JavaScript takes and Rust refuses. */
const LEAF = one(
  ...['0', '-0', '1', '1.0', '1e21', '1E-7', '123456789012345678901234567890', '0.1', '5e-324'],
  ...[
    '1e-400',
    'true',
    'false',
    'null',
    '"a"',
    '""',
    '"\\u0000"',
    '"\\ud83c\\udf89"',
    '"\u00fc\u2028"',
  ],
  ...['"</script>"', '"\\/"', '01', '+1', '.5', '1.', 'NaN', "'a'", '"\n"', '"\\x"', ''],
  ...['9007199254740993', '1.7976931348623157e308', '0.000001', '1e-7', '1e20', '"\u{1f389}"'],
)
const KEY = one(
  ...['a', 'b', 'name', 'n', 'list', '__proto__', 'constructor', '1', '0', '-1', '10', '01', ''],
  ...['toString', '\\u0061', '4294967295', '4294967294', '\u00e9'],
)
const JSON_TEXT = fc.letrec<{ value: string }>((tie) => ({
  value: fc.oneof(
    { maxDepth: 4, withCrossShrink: true },
    LEAF,
    fc.array(tie('value'), { maxLength: 3 }).map((all) => `[${all.join(', ')}]`),
    fc
      .array(fc.tuple(KEY, tie('value')), { maxLength: 4 })
      .map((all) => `{${all.map(([key, value]) => `"${key}":${value}`).join(',')}}`),
  ),
})).value
const CHECKED = fc.oneof(
  JSON_TEXT,
  fc
    .record({
      name: fc.oneof(one('"Ada"', '"abcdef"', '"\u{1f389}\u{1f389}\u{1f389}"'), LEAF),
      n: LEAF,
      list: JSON_TEXT,
    })
    .map(({ name, n, list }) => `{"name":${name},"n":${n},"list":${list}}`),
  one('{"name":"Ada"}', '{"name":"Ada","n":1,"list":["a"]}', '{"name":"Ada","x":1}'),
)

const get = (target: string, ...headers: [string, string][]): Sent => ({
  method: 'GET',
  target,
  headers,
})
const post = (target: string, type: string, body: string): Sent => ({
  method: 'POST',
  target,
  headers: [['content-type', type]],
  body,
})
const REQUESTS: Readonly<Record<string, fc.Arbitrary<Sent>>> = {
  'a param, a query, cookies and a header': fc
    .tuple(SEGMENT, QUERY, COOKIES, HEADER)
    .map(([id, query, cookie, header]) =>
      get(`/api/echo/${id || 'a'}${query}`, ['cookie', cookie], ['x-t', header]),
    ),
  'the rest of a path': fc
    .array(fc.oneof(SEGMENT, one('', '.', '..', 'keep', '%2e%2e', 'Keep', 'kee%70', 'a:', '\\')), {
      maxLength: 4,
    })
    .map((all) => get(`/api/rest/${all.join('/')}`)),
  'a page that shows its input': fc
    .tuple(SEGMENT, VALUE)
    .map(([id, q]) => get(`/p/${id || 'a'}?q=${q}`, ['accept', 'text/html'])),
  'any path': fc
    .tuple(fc.array(SEGMENT, { minLength: 1, maxLength: 3 }), one('/', '//', '/./', '/../'), QUERY)
    .map(([all, between, query]) => get(`/${all.join(between)}${query}`)),
  'the spellings of a path with a rule': fc
    .tuple(
      fc.array(
        one('admin', 'area', '%61dmin', '%2F', '..', '.', '', '%2e%2e', 'x', '\\', ';x', 'Admin'),
        {
          maxLength: 5,
        },
      ),
      one('/', ''),
    )
    .map(([all, between]) => get(`/admin/${all.join(between)}`)),
  'a part of a file': RANGE.map((range) => get('/data.txt', ['range', range])),
  'what the visitor accepts': fc
    .tuple(one('/missing', '/', '/api/missing', '/api/echo/a'), ACCEPT)
    .map(([path, accept]) => get(path, ['accept', accept])),
  'other methods': fc
    .tuple(
      one('HEAD', 'OPTIONS', 'PUT', 'DELETE', 'PATCH', 'POST'),
      one('/', '/data.txt', '/api/echo/a', '/api/json', '/missing', '/p/a'),
    )
    .map(([method, target]) => ({ method, target, headers: [] })),
  'a JSON body': fc
    .tuple(one('application/json', 'application/json; charset=utf-8', 'text/plain', ''), JSON_TEXT)
    .map(([type, body]) => post('/api/json', type, body)),
  'a body with a schema': fc
    .tuple(one('application/json', 'APPLICATION/JSON', 'text/plain', ''), QUERY, CHECKED)
    .map(([type, query, body]) => post(`/api/checked${query}`, type, body)),
  'a form': fc
    .tuple(
      one(
        ...['application/x-www-form-urlencoded', 'application/x-www-form-urlencoded;charset=UTF-8'],
        ...[
          'text/plain',
          'application/json',
          '',
          'multipart/form-data',
          'multipart/form-data; boundary=a',
        ],
      ),
      PAIRS,
    )
    .map(([type, body]) => post('/api/form', type, body)),
}

/* ------------------------------------------------------------ answers */

/** The headers that both have to send alike. */
const SAME = [
  ...['content-type', 'location', 'content-range', 'accept-ranges', 'x-admin', 'x-keep', 'allow'],
  ...['set-cookie', 'vary', 'cache-control', 'content-security-policy'],
]

/** The bytes of a body that came in chunks. */
function unchunked(body: Buffer): Buffer {
  const out: Buffer[] = []
  for (let at = 0; ; ) {
    const end = body.indexOf('\r\n', at)
    const size = Number.parseInt(body.toString('latin1', at, end), 16)
    if (end < 0 || !size) return Buffer.concat(out)
    out.push(body.subarray(end + 2, end + 2 + size))
    at = end + 4 + size
  }
}

/** The status, the headers of `SAME` and the text of an answer. What differs with each build or request is left out. */
function read(answer: Buffer): { status: string; headers: Record<string, string>; body: string } {
  const end = answer.indexOf('\r\n\r\n')
  const [first = '', ...lines] = answer.toString('latin1', 0, end).split('\r\n')
  const all = new Headers(
    lines.map((line): [string, string] => {
      const colon = line.indexOf(':')
      return [line.slice(0, colon), line.slice(colon + 1).trim()]
    }),
  )
  const rest = answer.subarray(end + 4)
  const body = all.get('transfer-encoding') === 'chunked' ? unchunked(rest) : rest
  return {
    status: first.split(' ')[1] ?? `no answer (${answer.length} bytes)`,
    headers: Object.fromEntries(
      SAME.flatMap((name) => (all.has(name) ? [[name, all.get(name) ?? '']] : [])),
    ),
    body: body
      .toString()
      .replace(/\/(_fyrqo|assets)\/[^"' )]*/g, '/$1/…')
      .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '…'),
  }
}

/** Sends a request on a connection of its own. */
function send(port: number, { method, target, headers, body }: Sent): Promise<Buffer> {
  const bytes = Buffer.from(body ?? '')
  const lines = [
    `${method} ${target} HTTP/1.1`,
    'host: localhost',
    'connection: close',
    ...headers.map(([name, value]) => `${name}: ${value}`),
    ...(body === undefined ? [] : [`content-length: ${bytes.length}`]),
  ]
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = []
    const socket = connect(port, '127.0.0.1', () => {
      socket.write(Buffer.concat([Buffer.from(`${lines.join('\r\n')}\r\n\r\n`, 'latin1'), bytes]))
    })
    socket.setTimeout(10_000, () => socket.destroy(new Error('no answer in 10 seconds')))
    socket.on('data', (part) => parts.push(Buffer.from(part)))
    socket.on('error', reject)
    socket.on('close', () => resolve(Buffer.concat(parts)))
  })
}

for (const [what, requests] of Object.entries(REQUESTS))
  test.skipIf(!cargo)(
    `both servers answer the same: ${what}`,
    async () => {
      await fc.assert(
        fc.asyncProperty(requests, async (request) => {
          const [typescript, rust] = await Promise.all(
            servers.map(async ({ port }) => read(await send(port, request))),
          )
          // A request that a host refuses itself has no body of Fyrqo's.
          if (
            typescript?.status === '400' &&
            rust?.status === '400' &&
            !(typescript.body && rust.body)
          )
            return
          expect(rust).toEqual(typescript)
        }),
        { numRuns: RUNS },
      )
    },
    600_000,
  )

test.skipIf(!cargo)('a field with a name that JavaScript gives a meaning is a field', async () => {
  const answers = (method: string, body: string) =>
    Promise.all(
      servers.map(async ({ port }) => {
        const request = { ...post('/api/names', 'application/json', body), method }
        const answer = read(await send(port, request))
        return [answer.status, answer.body]
      }),
    )
  for (const method of ['POST', 'PUT']) {
    const right = '{"__proto__":9,"toString":"a"}'
    const passed = ['200', `{"body":${right}}`]
    expect(await answers(method, right)).toEqual([passed, passed])
    for (const wrong of ['{"__proto__":"text"}', '{"__proto__":10}', '{"toString":"a"}']) {
      const [typescript, rust] = await answers(method, wrong)
      expect(typescript?.[0], wrong).toBe('400')
      expect(typescript?.[1], wrong).toContain('/body/__proto__')
      expect(rust, wrong).toEqual(typescript)
    }
  }
})

test.skipIf(!cargo)('and neither has stopped or logged an error of its own', async () => {
  for (const { proc, port, errors } of servers) {
    expect([proc.exitCode, errors.join('')]).toEqual([null, ''])
    expect(read(await send(port, get('/'))).status).toBe('200')
  }
})
