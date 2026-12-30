/**
 * Calls to other servers from a server in Duoryn (`duoryn-calls.test.ts`): what endpoints and pages send, what they read of an
 * answer, and the answers of a server that behaves in every way it may. Each result is the one of the same app without the
 * program, whether the program could do it or had to leave it to the JavaScript.
 */
import { createServer, type Server } from 'node:http'
import { brotliCompressSync, deflateRawSync, deflateSync, gzipSync } from 'node:zlib'

/** The name of the variable that has the address of `otherServer`. */
export const OTHER = 'OTHER_URL'

const LIB = `export interface User { name: string; age: number; tags: string[]; note?: string; gone: string | null }
export async function user(base: string, path: string): Promise<User> {
  const answer = await fetch(\`\${base}\${path}\`)
  const found: User = await answer.json()
  return found
}
`

/** An endpoint that asks for the path in \`?path=\`. */
const asking = (
  does: string,
  before = '',
): string => `import { type EndpointHandler, error, json } from 'fyrqo/server'
${before}export const GET: EndpointHandler = async (ctx) => {
  const base = ctx.platform.env.${OTHER}
  if (!base) throw error(500, 'no other server')
  const path = ctx.url.searchParams.get('path') ?? '/user'
  ${does}
}
`

export const CALL_FILES = {
  // Only what waits can be late: the first is the JavaScript's, and the other never gets the 504.
  'src/routes/out/late/+server.ts': asking(
    'return json(await (await fetch(base + path)).text())',
    'export const rules = { timeout: 150 }\n',
  ),
  'src/routes/out/early/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
export const rules = { timeout: 1 }
export const GET: EndpointHandler = () => {
  let all = 0
  for (let i = 0; i < 20_000_000; i++) all += i % 7
  return json({ all })
}
`,
  'src/env.d.ts': `export {}\ndeclare module 'fyrqo/router' { interface Platform { env: { ${OTHER}?: string } } }\n`,
  'src/lib/user.ts': LIB,
  'src/routes/out/json/+server.ts': asking(
    'const answer = await fetch(base + path)\n  return json({ of: path, data: await answer.json() })',
  ),
  // JSON without a type, of which the code only asks whether there is any.
  'src/routes/out/there/+server.ts': asking(
    "const answer = await fetch(base + path)\n  const data = await answer.json()\n  if (data === null) return json('null')\n  if (!data) return json('false')\n  return data ? json({ data }) : json(1)",
  ),
  // Functions that give what the other server sent, with fields that its type does not have.
  'src/lib/kept.ts': `import type { User } from './user'
export const userOf = async (base: string, path: string): Promise<User> => {
  const answer = await fetch(base + path)
  return answer.json()
}
export const maybeUser = (base: string, path: string) => (path === '/none' ? null : userOf(base, path))
export async function around(base: string, path: string) {
  const user = await userOf(base, path)
  return { user, first: user.tags[0] ?? null, at: [user.age] }
}
`,
  'src/routes/out/kept/+server.ts': asking(
    'return json(await userOf(base, path))',
    "import { userOf } from '../../../lib/kept'\n",
  ),
  'src/routes/out/around/+server.ts': asking(
    'const found = await around(base, path)\n  const other = (await maybeUser(base, path)) ?? found.user\n  return json({ found, other, name: found.user.name })',
    "import { around, maybeUser } from '../../../lib/kept'\n",
  ),
  'src/routes/out/text/+server.ts': asking(
    "const answer = await fetch(base + path, { headers: { 'X-One': ' a b ', accept: 'text/plain', connection: 'close' } })\n  return json({ status: answer.status, ok: answer.ok, kind: answer.headers.get('Content-Type'), none: answer.headers.get('x-none'), two: answer.headers.get('x-two'), text: await answer.text() })",
  ),
  'src/routes/out/typed/+server.ts': asking(
    'const answer = await fetch(base + path)\n  if (!answer.ok) return json({ failed: answer.status }, { status: 502 })\n  const user: User = await answer.json()\n  return json({ name: user.name.toUpperCase(), next: user.age + 1, first: user.tags[0] ?? null, note: user.note ?? null, all: user })',
    "import type { User } from '../../../lib/user'\n",
  ),
  'src/routes/out/cast/+server.ts': asking(
    'const rows = (await (await fetch(base + path)).json()) as { id: number }[]\n  let sum = 0\n  for (const row of rows) sum += row.id\n  return json({ sum, rows })',
  ),
  'src/routes/out/two/+server.ts': asking(
    "const first = await user(base, path)\n  const second = await user(base, '/user')\n  return json({ names: [first.name, second.name] })",
    "import { user } from '../../../lib/user'\n",
  ),
  // All at once, and what only calculates beside them.
  'src/routes/out/both/+server.ts': asking(
    "const [one, two, three] = await Promise.all([\n    fetch(base + path),\n    fetch(`${base}/away`, { headers: { 'x-one': 'b' } }),\n    fetch(`${base}${path}`, { method: 'HEAD' }),\n  ])\n  const user: User = await two.json()\n  return json({ data: await one.json(), status: [one.status, two.status, three.status], name: user.name })",
    "import type { User } from '../../../lib/user'\n",
  ),
  'src/routes/out/mixed/+server.ts': asking(
    "const [length, answer, words] = await Promise.all([sizeOf(path), fetch(base + path), Promise.all(['a', path].map((word) => upper(word)))])\n  const sizes = await Promise.all(words.map(async (word, i) => {\n    const size = await sizeOf(word)\n    return size + i\n  }))\n  const same = await Promise.all(words.map(sizeOf))\n  return json({ length, status: answer.status, words, sizes, same })",
    'const sizeOf = async (text: string) => text.length\nconst upper = async (text: string) => text.toUpperCase()\n',
  ),
  'src/routes/out/each/+server.ts': asking(
    "const [one, two] = await Promise.all([user(base, path), user(base, '/user')])\n  return json([one.name, two.name])",
    "import { user } from '../../../lib/user'\n",
  ),
  'src/routes/out/caught/+server.ts': asking(
    "try {\n    const answer = await fetch(path.startsWith('/') ? `${base}${path}` : path)\n    return json({ text: (await answer.text()).length })\n  } catch (e) {\n    return json({ failed: e instanceof Error ? e.name + ': ' + e.message : 'unknown' }, { status: 502 })\n  }",
  ),
  // A time limit of their own, for one call and for each of two.
  'src/routes/out/limit/+server.ts': asking(
    "const ms = Number(ctx.url.searchParams.get('ms') ?? '')\n  try {\n    const answer = await fetch(base + path, { headers: { 'x-one': 'c' }, signal: AbortSignal.timeout(ms) })\n    return json({ text: (await answer.text()).length })\n  } catch (e) {\n    return json({ failed: e instanceof Error ? e.name + ': ' + e.message : 'unknown' }, { status: 502 })\n  }",
  ),
  'src/routes/out/limits/+server.ts': asking(
    "const [one, two] = await Promise.all([\n    fetch(base + path, { signal: AbortSignal.timeout(ctx.url.searchParams.has('ms') ? 100 : 5_000) }),\n    fetch(`${base}/slow`),\n  ])\n  return json([one.status, two.status])",
  ),
  'src/routes/out/changed/+server.ts': asking(
    "const answer = await fetch(base + path)\n  const user: User = await answer.json()\n  user.name = 'new'\n  user.tags.push('more')\n  return json({ user })",
    "import type { User } from '../../../lib/user'\n",
  ),
  'src/routes/out/part/+server.ts': asking(
    'const answer = await fetch(base + path)\n  const user: User = await answer.json()\n  const kept = user.tags\n  return json({ kept, more: [user, user.gone], text: JSON.stringify(user) })',
    "import type { User } from '../../../lib/user'\n",
  ),
  'src/routes/out/send/+server.ts': `import { type EndpointHandler, error, json } from 'fyrqo/server'
export const POST: EndpointHandler = async (ctx) => {
  const base = ctx.platform.env.${OTHER}
  if (!base) throw error(500, 'no other server')
  const path = ctx.url.searchParams.get('path') ?? '/echo'
  const answer = await fetch(\`\${base}\${path}\`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: ctx.request.headers.get('authorization') ?? 'none' },
    body: JSON.stringify({ path, text: '☕ "x"' }),
  })
  return json({ status: answer.status, data: await answer.json() }, { status: 201 })
}
`,
  'src/routes/out/again/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
export const POST: EndpointHandler = async (ctx) => {
  const base = ctx.platform.env.${OTHER} ?? ''
  const made = await fetch(\`\${base}/echo\`, { method: 'POST', body: 'one' })
  const list = await fetch(\`\${base}/user\`)
  return json([made.status, list.status])
}
`,
  'src/routes/out/page/+page.tsx': `import type { RequestContext } from 'fyrqo/server'
import type { User } from '../../../lib/user'
export const loader = async (ctx: RequestContext) => {
  const answer = await fetch(\`\${ctx.platform.env.${OTHER} ?? ''}\${ctx.url.searchParams.get('path') ?? '/user'}\`)
  const user: User = await answer.json()
  return { name: user.name, tags: user.tags }
}
export default function Page({ data }: { data: { name: string; tags: string[] } }) {
  return <main><h1>{data.name}</h1><ul>{data.tags.map((tag) => <li>{tag}</li>)}</ul></main>
}
`,
} as const

/** What the program does not answer itself, and a part of the reason. */
export const CALLS_THAT_STAY = {
  '/out/again': 'has to be the last one',
  '/out/changed': 'changing an object',
  '/out/each': 'JavaScript asks the other servers at once here',
  '/out/late': 'a rule for `timeout`, and it waits for a call',
}

/** The answers of the other server, by their path. */
const long = JSON.stringify(
  Array.from({ length: 3000 }, (_, i) => ({ id: i, name: `n${(i * 7919) % 1000}`, part: i / 7 })),
)
const USER = { name: 'Zoë <b>', age: 41.5, tags: ['a', '☕'], gone: null }
type Reply = {
  status?: number
  headers?: Record<string, string | string[]>
  body?: string | Buffer
}
const REPLIES: Readonly<Record<string, Reply>> = {
  '/user': { body: JSON.stringify(USER) },
  '/user/more': {
    body: JSON.stringify({ zip: 7, 2: 'two', 1: 'one', ...USER, note: 'x' }, null, 2),
  },
  '/user/null': { body: JSON.stringify({ ...USER, note: null }) },
  '/user/none': { body: '{"name":"n","age":1,"tags":[]}' },
  '/user/wrong': { body: '{"name":"n","age":"1","tags":[]}' },
  '/user/twice': { body: '{"name":"n","age":1,"age":2,"tags":[],"gone":"y"}' },
  '/rows': { body: '[{"id":1},{"id":2.5,"more":true}]' },
  '/numbers': { body: '[1.0,-0,1e3,1E-7,0.1,100,123456789012345678,0.30000000000000004,1e999,-5]' },
  '/letters': { body: '["\\u00e9\\u2615","\\ud800","\\/","\\u001f","\\b\\f","\u2028"]' },
  '/spaces': { body: ' \n{ "a" : [ ] , "b" : { } }\t' },
  '/mark': { body: '\ufeff{"a":1}' },
  '/value': { body: 'null' },
  '/no': { body: ' false' },
  '/zero': { body: '-0.0e1' },
  '/blank': { body: '""' },
  '/broken': { body: '{"a":1' },
  '/empty': { body: '' },
  '/bytes': { body: Buffer.from([0x22, 0xff, 0x22]) },
  '/long': { body: long },
  '/gzip': { headers: { 'content-encoding': 'gzip' }, body: gzipSync(long) },
  '/deflate': { headers: { 'content-encoding': 'deflate' }, body: deflateSync(long) },
  '/raw': { headers: { 'content-encoding': 'deflate' }, body: deflateRawSync(long) },
  '/br': { headers: { 'content-encoding': 'br' }, body: brotliCompressSync(long) },
  '/headers': { headers: { 'content-type': 'text/plain', 'x-two': ['1', '2'] }, body: 'two' },
  '/nothing': { status: 204 },
  '/missing': { status: 404, body: '{"why":"no"}' },
  '/down': { status: 503, body: 'down' },
  '/away': { status: 302, headers: { location: '/user' } },
  '/away/step': { status: 301, headers: { location: '../user?x=1' } },
  '/away/seen': { status: 307, headers: { location: '/echo' } },
  '/away/get': { status: 303, headers: { location: '/echo' } },
  '/away/loop': { status: 302, headers: { location: '/away/loop' } },
  '/away/far': { status: 302, headers: { location: 'ftp://example.com/' } },
  '/away/twice': { status: 302, headers: { location: '/away' } },
  '/away/out': { status: 302, headers: { location: 'http://localhost:1/' } },
  '/slow': { body: '"slow"' },
  '/large': { body: 'x'.repeat(5 * 1024 * 1024 + 1) },
}

/** Another server, which says what it was asked at `/echo` and counts it. */
export async function otherServer(): Promise<{ url: string; sent(): number; stop(): void }> {
  let sent = 0
  const server: Server = createServer((request, response) => {
    let body = ''
    request.on('data', (part) => {
      body += part
    })
    request.on('end', () => {
      const path = (request.url ?? '').split('?')[0] ?? ''
      const said = ['accept', 'authorization', 'content-type', 'user-agent', 'x-one']
      const headers = Object.fromEntries(said.map((name) => [name, request.headers[name] ?? null]))
      if (path === '/echo') sent++
      if (path === '/cut') return void response.destroy()
      const reply: Reply =
        path === '/echo'
          ? { body: JSON.stringify({ method: request.method, headers, body }) }
          : (REPLIES[path] ?? { status: 404, body: `"no ${request.url}"` })
      const answer = (): void => {
        response.setHeader('content-type', 'application/json')
        response.writeHead(reply.status ?? 200, reply.headers)
        response.end(reply.body)
      }
      if (path === '/slow') setTimeout(answer, 400)
      else answer()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const at = server.address()
  if (typeof at !== 'object' || !at) throw new Error('The other server has no port.')
  const stop = (): void => {
    server.closeAllConnections()
    server.close()
  }
  return { url: `http://127.0.0.1:${at.port}`, sent: () => sent, stop }
}

/** Limits that a call has itself: none is reached, one is, and what is no time. */
const limits = (path: string, all: readonly (string | number)[]): [string][] =>
  all.map((ms) => [`/out/limit?path=${path}&ms=${ms}`])

const paths = (route: string, all: readonly string[]): [string][] =>
  all.map((path) => [`${route}?path=${encodeURIComponent(path)}`])

const USERS = ['/user', '/user/more', '/user/null', '/user/none', '/user/wrong', '/user/twice']
const JSONS = ['/numbers', '/letters', '/spaces', '/mark', '/value', '/broken', '/empty', '/bytes']
const CODED = ['/long', '/gzip', '/deflate', '/raw', '/br']
const LED = ['/away', '/away/step', '/away/loop', '/away/far']

/** Options with which more calls fail: an address that is allowed, and little time, few bytes and one redirect. */
export const NARROW = `fetch: { allow: ['127.0.0.1'], timeoutMs: 250, responseBytes: 2000, redirects: 1 }`

/** What the tests ask an app with these options. */
export const NARROW_CASES: [string, RequestInit?][] = [
  ...paths('/out/caught', [
    '/user',
    '/long',
    '/gzip',
    '/slow',
    '/away',
    '/away/twice',
    '/away/out',
  ]),
  ...paths('/out/caught', ['http://localhost:1/', 'http://example.com/']),
  ...paths('/out/json', ['/long', '/slow', '/away/twice']),
  ...paths('/out/both', ['/user', '/long', '/slow', '/away/twice']),
  ...limits('/slow', [100, 100.9, 2000]),
  ['/out/send?path=/slow', { method: 'POST' }],
  ['/out/send?path=/long', { method: 'POST' }],
]

/** What the tests ask both servers. */
export const CALL_CASES: [string, RequestInit?][] = [
  ['/out/late?path=/user'],
  ['/out/late?path=/slow'],
  ['/out/late?path=/slow', { headers: { accept: 'text/html' } }],
  ['/out/early'],
  ...paths('/out/there', ['/user', '/value', '/no', '/zero', '/blank', '/spaces', '/broken']),
  ...paths('/out/json', [...USERS, ...JSONS, ...CODED, ...LED, '/missing', '/nothing', '/echo']),
  ...paths('/out/text', [...CODED, ...LED, '/headers', '/bytes', '/mark', '/nothing', '/down']),
  ...paths('/out/text', ['/echo', '/user?a=1&b=%20#c', '/a b/ü', '/./user', '/x/../user']),
  ...paths('/out/typed', [...USERS, '/missing', '/rows', '/broken']),
  ...paths('/out/changed', USERS),
  ...paths('/out/kept', [...USERS, '/missing', '/broken']),
  ...paths('/out/around', [...USERS, '/missing', '/broken']),
  ...paths('/out/part', USERS),
  ...paths('/out/cast', ['/rows', '/value', '/user']),
  ...paths('/out/two', USERS),
  ...paths('/out/both', [
    ...USERS,
    ...JSONS,
    ...CODED,
    ...LED,
    '/missing',
    '/nothing',
    '/cut',
    '/slow',
  ]),
  ...paths('/out/both', ['/a b/ü', '/echo']),
  ...paths('/out/mixed', ['/user', '/missing', '/cut']),
  ...paths('/out/each', ['/user']),
  ...paths('/out/caught', ['/user', '/cut', '/away/loop', '/large', 'http://127.0.0.1:1/']),
  ...paths('/out/caught', ['nowhere', 'ftp://example.com/', 'http://a:b@127.0.0.1/']),
  ...limits('/user', [2000, 1e9, 1e300, -1, 'NaN']),
  ...limits('/slow', [0, 0.5, 100, 5000]),
  ...limits('/away', [2000]),
  ...paths('/out/limits', ['/user', '/slow']),
  ['/out/limits?ms=1&path=/slow'],
  ['/out/limits?ms=1&path=/user'],
  ...paths('/out/page', ['/user', '/user/more', '/user/wrong', '/broken']),
  ...['/echo', '/away/seen', '/away/get', '/missing', '/broken', '/gzip'].map(
    (path): [string, RequestInit] => [
      `/out/send?path=${encodeURIComponent(path)}`,
      { method: 'POST', headers: { authorization: 'Bearer 1' } },
    ],
  ),
  ['/out/again', { method: 'POST' }],
]
