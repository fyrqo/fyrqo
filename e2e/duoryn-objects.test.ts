/**
 * End-to-end: functions in objects, `users.find(id)`, in a server in Duoryn: objects at the top of a file, those that a
 * function makes, and those that have the names of methods of a list. The app on Bun alone answers the same. Skipped
 * without the compiler (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'

const LIB = `import { error, json, type RequestContext } from 'fyrqo/server'
export interface Row { id: number; name: string }
export interface Repo { find(id: number): Row | undefined; all(): Row[]; count: () => number }
export const ROWS: Row[] = [{ id: 1, name: 'ada' }, { id: 2, name: 'bo' }]
export const users = {
  LIMIT: 2,
  find(id: number): Row | undefined { return ROWS.find((r) => r.id === id) },
  all() { return ROWS.slice(0, this.LIMIT) },
  count: () => ROWS.length,
  names() { return this.all().map((r) => r.name) },
  must(id: number): Row {
    const row = users.find(id)
    if (!row) throw error(404, 'No user ' + id)
    return row
  },
  async load(id: number) { return users.must(id) },
  who: ({ url }: RequestContext) => url.searchParams.get('who') ?? 'nobody',
  bearer: (request: Request) => request.headers.get('authorization')?.slice(7) ?? null,
  json(id: number) { return json(users.must(id), { headers: { 'x-id': String(id) } }) },
}
export const copied: typeof users = { ...users, all: () => [] }
export const partly = {
  MAX: 4,
  old(n: number) { return new WeakRef({ n }).deref()?.n ?? 0 },
  now: (n: number) => n + partly.MAX,
}
export const typed: Repo = { find: (id) => ROWS.find((r) => r.id === id), all() { return ROWS }, count: () => 7 }
export const fmt = {
  price(n: number) { return n.toFixed(2) },
  text: { up: (t: string) => t.toUpperCase(), both(t: string) { return this.up(t) + users.LIMIT } },
}
export const make = (rows: Row[]) => ({ count() { return rows.length }, names: () => rows.map((r) => r.name), size: rows.length })
export const makeRepo = (rows: Row[]): Repo => ({ find(id) { return rows.find((r) => r.id === id) }, all: () => rows, count: () => rows.length })
export const made = make(ROWS)
export const ops: Record<string, (n: number) => number> = { up: (n) => n + 1, down(n) { return n - 1 } }
export const counted = (of: { count(): number }) => of.count()
export const changed = { a: () => 1, max: 1 }
export const swapped = { a: () => 1, max: 1 }
export const read = () => [swapped.a(), swapped.max]
changed.a = () => 2
export default { hello(name: string) { return 'hello ' + name }, deep: { n: () => 1 } }
`
const GET: Record<string, string> = {
  find: 'json([users.find(1)?.name, users.find(9) ?? null, users.count()])',
  self: 'json([users.all(), users.names()])',
  must: 'json(users.must(Number(url.searchParams.get("id"))))',
  load: 'json(await users.load(Number(url.searchParams.get("id"))))',
  many: 'json(await Promise.all([1, 2].map((id) => users.load(id))))',
  loads: 'json(await Promise.all([1, 2].map(users.load)))',
  ctx: 'json([users.who(ctx), users.bearer(ctx.request)])',
  answer: 'users.json(Number(url.searchParams.get("id")))',
  typed: 'json([typed.find(1), typed.all(), typed.count()])',
  copied: 'json([copied.names(), copied.count()])',
  partly: 'json([partly.now(1), partly.MAX])',
  detached: 'json([1].map(users.find))',
  lost: 'json([1].map(users.names))',
  unbound: '{ const { names } = users; return json(names()) }',
  callback: 'json([[1, 2.5].map(fmt.price), ["a"].map(fmt.text.up), fmt.text.both("b")])',
  make: '{ const r = make(ROWS); return json([r.count(), r.names(), r.size, r]) }',
  repo: '{ const r = makeRepo(ROWS); return json([r.find(2), r.all().length, r.find(5)?.name ?? "none"]) }',
  made: 'json([made.count(), made.names()])',
  ops: '{ const op = ops[url.searchParams.get("op") ?? ""]; return op ? json(op(1)) : json("none", { status: 404 }) }',
  local:
    '{ const math = { twice(n: number) { return n * 2 }, get() { return 3 } }; return json([math.twice(4), math.get()]) }',
  passed: 'json([counted(users), counted(typed), counted({ count: () => 4 })])',
  keys: 'json(Object.keys(users))',
  whole: 'json(users)',
  madeKeys: 'json(Object.keys(make(ROWS)))',
  taken: '{ const { count, LIMIT } = users; return json([count(), LIMIT]) }',
  other: 'json([lib.users.count(), lib.fmt.text.up("x")])',
  usual: 'json([other.hello("you"), other.deep.n()])',
  changed: 'json([changed.a(), changed.max])',
  swap: '{ if (url.search) { swapped.a = () => 5; swapped.max = 6 } return json(read()) }',
  direct: 'json(swapped.a())',
  read: 'json([swapped.a(), swapped.max, ...read()])',
}
const NAMES =
  'copied, partly, changed, counted, fmt, made, make, makeRepo, ops, ROWS, read, swapped, typed, users'
const endpoint = (
  does: string,
): string => `import { type EndpointHandler, json } from 'fyrqo/server'
import other, { ${NAMES.split(', ')
  .filter((name) => new RegExp(`(?<!\\w\\.|\\w)${name}\\b`).test(does))
  .join(', ')} } from '../../lib/users.ts'
import * as lib from '../../lib/users.ts'
export const GET: EndpointHandler = async (ctx) => {
  const { url } = ctx
  ${does.startsWith('{') ? does.slice(1, -1) : `return ${does}`}
}
`
const FILES = {
  'src/lib/users.ts': LIB,
  'src/routes/page/+page.tsx': `import type { PageProps } from 'fyrqo/router'
import { fmt, users } from '../../lib/users.ts'
const parts = { row: (name: string) => <li>{name}</li>, title() { return <h1>{users.count()}</h1> } }
export const loader = () => ({ all: users.all() })
export default ({ data }: PageProps<'/page'>) => <main>{parts.title()}<ul>{data.all.map((r) => parts.row(fmt.text.up(r.name)))}</ul></main>
`,
  ...Object.fromEntries(
    Object.entries(GET).map(([name, does]) => [`src/routes/${name}/+server.ts`, endpoint(does)]),
  ),
}

describe.skipIf(!hasDuoryn)('functions in objects, in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  beforeAll(async () => {
    app = bothServers('duoryn-objects', FILES)
    both = await app.serve('objects', '', {})
  }, 600_000)
  afterAll(() => app?.end())

  // An object with a method that says `this` stays as a whole, also a copy, and its other functions do not.
  test('what is changed while the server runs or needs the object as a whole stays JavaScript', () => {
    const told = both.log.split('JavaScript answers')[1]?.split('packaging')[0] ?? ''
    expect(told.match(/^ {2}\/.*$/gm)?.map((line) => line.split(':')[0]?.trim())).toEqual([
      ...['/changed', '/copied', '/direct', '/keys', '/lost', '/madeKeys', '/passed', '/read'],
      ...['/swap', '/taken', '/unbound', '/usual', '/whole'],
    ])
  })
  for (const path of [
    ...Object.keys(GET).map((name) => `/${name}`),
    ...['/must?id=1', '/must?id=8', '/load?id=2', '/load?id=8', '/answer?id=1', '/answer?id=8'],
    ...[
      '/ctx?who=%C3%A9',
      '/ops?op=up',
      '/ops?op=down',
      '/swap?now',
      '/direct',
      '/read',
      '/swap',
      '/page',
    ],
  ])
    test(path, async () => {
      const init = { headers: { 'accept-encoding': 'identity', authorization: 'Bearer abc' } }
      expect(await got(both.duo, path, init)).toEqual(await got(both.alone, path, init))
    })
})
