/**
 * End-to-end: route files that only hand on what another file of the app has, in a server in Duoryn. Each request is asked
 * of the same app on Bun alone too. Skipped without the compiler (`FYRQO_DUORYN`) and where Duoryn has no program for the
 * system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'

const FILES = {
  'src/features/orders.ts': `import { json, notFound, type RequestContext } from 'fyrqo/server'
const ORDERS = [{ id: 1, name: 'a' }, { id: 2, name: '<b>' }]
export const list = (ctx: RequestContext) => json({ orders: ORDERS, q: ctx.url.searchParams.get('q') })
export async function add(ctx: RequestContext) {
  const text = await ctx.request.text()
  if (text === 'none') throw notFound()
  return json({ text }, { status: 201, headers: { 'x-added': 'yes' } })
}
export default function one(ctx: RequestContext) {
  return json(ORDERS.find((of) => String(of.id) === ctx.url.searchParams.get('id')) ?? null)
}
export function read(ctx: RequestContext) {
  const name = ctx.url.searchParams.get('name')
  if (name === 'none') throw notFound()
  return { name: name ?? 'nobody', orders: ORDERS }
}
`,
  'src/features/account.tsx': `import type { JSX } from 'fyrqo'
export interface Order { id: number; name: string }
export const Rows = (props: { orders: Order[] }) => <ul>{props.orders.map((of) => <li>{of.name}</li>)}</ul>
export function AccountPage({ data }: { data: { name: string; orders: Order[] } }) {
  return <main><h1>{data.name}</h1><Rows orders={data.orders} /></main>
}
export function Plain() { return <p>plain</p> }
export const Whole = (props: { data: { name: string } }) => <h2 title={props.data.name}>{props.data.name}</h2>
export default function Frame({ children }: { children: JSX.Element }) { return <section>{children}</section> }
`,
  'src/features/body.ts': `import { error, type RequestContext } from 'fyrqo/server'
export interface Sent { name: string; n: number }
export async function sent(ctx: RequestContext): Promise<Sent> {
  if (ctx.request.headers.get('content-type') !== 'application/json') throw error(415, 'send JSON')
  const body: Sent = await ctx.request.json()
  if (!body.name) throw error(422, 'no name')
  return body
}
export const words = async (ctx: RequestContext) => (await ctx.request.text()).split(' ')
export const counted = async (ctx: RequestContext) => (await words(ctx)).length
`,
  'src/routes/sent/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
import { sent } from '../../features/body.ts'
export async function POST(ctx: RequestContext) {
  const body = await sent(ctx)
  return json({ name: body.name, next: body.n + 1 })
}
export async function PUT(ctx: RequestContext) {
  try {
    const { name } = await sent(ctx)
    return json(name)
  } catch {
    return json('bad', { status: 400 })
  }
}
`,
  'src/routes/words/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
import { counted, words } from '../../features/body.ts'
export const POST = async (ctx: RequestContext) => json(ctx.url.search ? await counted(ctx) : (await words(ctx))[0] ?? null)
`,
  'src/routes/twice/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
import { counted } from '../../features/body.ts'
export const POST = async (ctx: RequestContext) => json([await counted(ctx), await ctx.request.text()])
`,
  'src/features/count.tsx': `import { signal } from 'fyrqo'
export function Count({ data }: { data: { name: string } }) {
  const n = signal(0)
  return <button type="button" onClick={() => n.value++}>{data.name} {n.value}</button>
}
`,
  'src/routes/orders/+server.ts': `export { add as POST, list as GET } from '../../features/orders.ts'\n`,
  'src/routes/first/+server.ts': `import { add, list as GET } from '../../features/orders.ts'\nexport { add as PUT, GET }\n`,
  'src/routes/one/+server.ts': `export { default as GET } from '../../features/orders.ts'\n`,
  'src/routes/account/+page.tsx': `export { read as loader } from '../../features/orders.ts'\nexport { AccountPage as default } from '../../features/account.tsx'\n`,
  'src/routes/own/+page.tsx': `import type { RequestContext } from 'fyrqo/server'
import { AccountPage } from '../../features/account.tsx'
export const loader = (ctx: RequestContext) => ({ name: ctx.url.pathname, orders: [{ id: 3, name: 'c' }], more: 1 })
export default AccountPage
`,
  'src/routes/whole/+page.tsx': `import { Whole } from '../../features/account.tsx'
export { read as loader } from '../../features/orders.ts'
export { Whole as default }
`,
  'src/routes/framed/+layout.tsx': `export { default } from '../../features/account.tsx'\n`,
  'src/routes/framed/+page.tsx': `export { Plain as default } from '../../features/account.tsx'\n`,
  'src/routes/small/+page.tsx': `import plain from '../../features/plain.tsx'\nexport default plain\n`,
  'src/features/plain.tsx': `export default () => <p>small</p>\n`,
  'src/routes/island/+page.tsx': `export { read as loader } from '../../features/orders.ts'\nexport { Count as default } from '../../features/count.tsx'\n`,
}

interface Sent {
  readonly method: string
  readonly body: string
  readonly headers?: Readonly<Record<string, string>>
}

const JSON_TYPE = { 'content-type': 'application/json' }

const ASKED: readonly (readonly [string, Sent?])[] = [
  ...['/orders', '/orders?q=%3C', '/first?q=1', '/one?id=2', '/one'].map((path) => [path] as const),
  ...[
    '/account',
    '/account?name=%3Ci%3E',
    '/account?name=none',
    '/own',
    '/whole?name=x',
    '/framed',
    '/island',
    '/small',
  ].map((path) => [path] as const),
  ['/orders', { method: 'POST', body: 'ü' }],
  ['/orders', { method: 'POST', body: 'none' }],
  ['/first', { method: 'PUT', body: 'a' }],
  ['/first', { method: 'POST', body: 'a' }],
  ...['{"name":"a","n":1}', '{"name":"","n":1}', '{"name":"a"}', '{', '', 'null'].flatMap((body) =>
    ['POST', 'PUT'].map((method) => ['/sent', { method, body, headers: JSON_TYPE }] as const),
  ),
  ['/sent', { method: 'POST', body: '{"name":"a","n":1}' }],
  ['/words', { method: 'POST', body: 'a b c' }],
  ['/words?n', { method: 'POST', body: 'a b c' }],
  ['/twice', { method: 'POST', body: 'a b c' }],
]

describe.skipIf(!hasDuoryn)('route files that hand on others, in a server in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Awaited<ReturnType<typeof app.serve>>
  beforeAll(async () => {
    app = bothServers('duoryn-thin', FILES)
    both = await app.serve('thin', '')
  }, 600_000)
  afterAll(() => app?.end())

  test('the program answers all but an island, and what may read a body twice', () => {
    const stays = both.log
      .slice(both.log.indexOf('JavaScript answers\n'))
      .match(/^ {2}[^\n]*\/\w+: .*$/gm)
    expect(stays).toEqual([
      expect.stringContaining('/island: '),
      expect.stringContaining('/small: '),
      expect.stringContaining('/twice: '),
    ])
  })
  for (const [path, init] of ASKED)
    test(`${init?.method ?? 'GET'} ${path} ${init?.body ?? ''} ${init?.headers ? 'JSON' : ''}`, async () => {
      const asked = { ...init, headers: { ...init?.headers, 'accept-encoding': 'identity' } }
      const [alone, duo] = await Promise.all(
        [both.alone, both.duo].map((url) => got(url, path, asked)),
      )
      expect(duo).toEqual(alone)
    })
})
