/**
 * End-to-end: an app's own classes in a server in Duoryn. Each route has the same answer as from the app on Bun alone.
 * Skipped without the compiler (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'

const SHOP = `import type { RequestContext } from 'fyrqo/server'
export interface Row { id: number; name: string; price: number }
export const ROWS: Row[] = [{ id: 1, name: 'Ada', price: 2 }, { id: 2, name: 'Bob', price: 5 }, { id: 7, name: 'Zoë \u{1f34e}', price: 7.5 }]

/** What most service classes are: fields that the constructor fills, methods, getters. */
export class Orders {
  static readonly kind = 'orders'
  private readonly rate = 1.5
  private readonly byId: Map<number, Row>
  readonly count: number
  readonly note?: string
  constructor(private readonly rows: Row[], readonly label = 'all') {
    const known = rows.map((row): [number, Row] => [row.id, row])
    this.byId = new Map(known)
    this.count = this.rows.length
  }
  static of(name: string): Orders { return new Orders([{ id: 1, name, price: 2 }], 'of ' + name) }
  get total(): number { return this.rows.reduce((sum, row) => sum + row.price * this.rate, 0) }
  get isEmpty() { return this.count === 0 }
  find(id: number): Row | undefined { return this.byId.get(id) }
  names(sep = ', ', { upper }: { upper?: boolean } = {}): string {
    const all = this.rows.map((row) => this.shown(row)).join(sep)
    return upper ? all.toUpperCase() : all
  }
  private shown(row: Row): string { return row.name + ' (' + this.label + ')' }
  async later(id: number): Promise<string> {
    await Promise.resolve()
    const row = this.find(id)
    if (!row) throw new Error('none ' + id)
    return row.name
  }
  passed(id: number): Promise<string> { return this.later(id) }
  above(min: number): Orders { return new Orders(this.rows.filter((row) => row.price > min), 'above ' + min) }
  asked(ctx: RequestContext, more: string): string { return ctx.url.pathname + more + this.label }
}
export class Secret {
  #rows: string[]
  readonly #sep = '+'
  constructor(rows: string[]) { this.#rows = rows.map((row) => row + '!') }
  get size() { return this.#rows.length }
  #one(n: number) { return this.#rows[n] ?? '' }
  all() { return this.#rows.join(this.#sep) + this.#one(0) }
}
export class Tree {
  constructor(readonly name: string, readonly inner: Tree[] = []) {}
  depth(): number { return 1 + Math.max(0, ...this.inner.map((tree) => tree.depth())) }
  walk(): string[] { return [this.name, ...this.inner.flatMap((tree) => tree.walk())] }
}
export class Range {
  readonly size: number
  constructor(readonly from: number, readonly to: number) {
    if (to < from) throw new RangeError('from ' + from + ' to ' + to)
    this.size = to - from
  }
  has(n: number): boolean { return n >= this.from && n < this.to }
}
export default class Named { constructor(readonly id: string) {} tag(): string { return '#' + this.id } }
export const shared = new Orders(ROWS)

// What changes, or is seen as a whole, has no form.
export class Counter { n = 0; add(): number { this.n++; return this.n } }
export const counter = new Counter()
export class Bag {
  constructor(private readonly rows: string[] = []) {}
  add(row: string): this { this.rows.push(row); return this }
  size(): number { return this.rows.length }
}
export const bag = new Bag(['a'])
export class Shown { b = 1; constructor(readonly a: string) {} toJSON(): string { return 'shown ' + this.a } }
export class Cat extends Tree { override depth(): number { return -1 } }
`

const QUERIES = ['', '?q=a', '?q=1', '?q=2', '?q=7', '?q=%F0%9F%8D%8E']

/** The body of an endpoint by its path. `q` is a text of the query, `n` its number. */
const COMPILED: Readonly<Record<string, string>> = {
  local: `const o = new Orders([{ id: n, name: q, price: 2 }]); return json({ total: o.total, count: o.count, label: o.label, empty: o.isEmpty, note: o.note ?? null })`,
  statics: `return json(Orders.of(q).names('-'))`,
  shared: `return json([shared.names(), shared.names('/', { upper: true }), shared.total])`,
  found: `const row = shared.find(n); return json(row ?? null)`,
  chain: `return json(shared.above(n).above(1).names())`,
  waits: `return json(await shared.later(n))`,
  passed: `try { return json(await shared.passed(n)) } catch (e) { return json(e instanceof Error ? e.message : '', { status: 404 }) }`,
  context: `return json(shared.asked(ctx, q))`,
  maps: `const all = new Map([['a', shared], ['1', Orders.of('x')]]); return json([all.get(q)?.count ?? 0, all.get(q)?.find(1)?.name ?? null, [...all.values()].map((o) => o.total)])`,
  narrowed: `const one = q ? new Orders(ROWS, q) : undefined; if (!one) return json('none'); return json(one.names())`,
  secret: `const s = new Secret([q, 'b']); return json([s.all(), s.size])`,
  tree: `const t = new Tree('a', [new Tree(q, [new Tree('c')]), new Tree('d')]); return json([t.depth(), t.walk(), t.inner[0]?.name])`,
  throws: `const r = new Range(1, n); return json([r.size, r.has(1), r.has(n)])`,
  caught: `try { return json(new Range(2, n).size) } catch (e) { return json(e instanceof Error ? e.message : '') }`,
  sorted: `const all = [new Named('b' + q), new Named('a')]; return json(all.map((one) => one.tag()).sort())`,
  changed: `const rows = [...ROWS]; const o = new Orders([...rows]); rows.push({ id: 9, name: q, price: 1 }); return json([o.count, o.names(), rows.length])`,
}
const STAYS: Readonly<Record<string, string>> = {
  counts: `return json(counter.add() > 0)`,
  reads: `return json(counter.n >= 0)`,
  fills: `const b = new Bag(); b.add(q).add('x'); return json(b.size())`,
  bag: `return json(bag.size())`,
  whole: `return json(new Tree(q))`,
  clone: `return json(structuredClone(new Tree(q)).name)`,
  json: `return json(JSON.stringify([new Shown(q)]))`,
  spread: `return json({ ...new Tree(q), more: 1 })`,
  keys: `return json(Object.keys(new Orders([])))`,
  asks: `return json('total' in shared)`,
  same: `const one = Orders.of(q); return json([one === Orders.of(q), one === one])`,
  as: `const one: { name: string } = new Tree(q); return json(one)`,
  text: `return json(String(new Tree(q)))`,
  is: `const one: unknown = shared; return json(one instanceof Orders)`,
  sets: `const one = new Shown(q); one.b = 5; return json(one.b)`,
  over: `const one: Tree = new Cat(q); return json(one.depth())`,
  fixed: `return json(Orders.kind)`,
  alias: `const rows = [...ROWS]; const o = new Orders(rows); rows.push({ id: 9, name: q, price: 1 }); return json([o.count, o.names()])`,
}
const endpoint = (body: string) => `import { json, type RequestContext } from 'fyrqo/server'
import Named, { Orders, Secret, Tree, Range, ROWS, shared, counter, Bag, bag, Shown, Cat } from '../../shop'
export const GET = async (ctx: RequestContext) => {
  const q = ctx.url.searchParams.get('q') ?? ''
  const n = Number(q)
  ${body}
}
`
const PAGE = `import type { RequestContext } from 'fyrqo/server'
import { Orders, ROWS } from '../../shop'
class Card { constructor(private readonly title: string) {} get upper() { return this.title.toUpperCase() } }
export const loader = async ({ url }: RequestContext) => {
  const orders = new Orders(ROWS, url.searchParams.get('q') ?? 'none')
  return { names: orders.names(), total: orders.total }
}
export default function Page({ data }: { data: { names: string; total: number } }) {
  const card = new Card(data.names)
  return <p title={card.upper}>{data.total}</p>
}
`
const routes = [...Object.keys(COMPILED), 'page']
const FILES = {
  'src/shop.ts': SHOP,
  'src/routes/page/+page.tsx': PAGE,
  ...Object.fromEntries(
    Object.entries({ ...COMPILED, ...STAYS }).map(([name, body]) => [
      `src/routes/${name}/+server.ts`,
      endpoint(body),
    ]),
  ),
}

describe.skipIf(!hasDuoryn)('own classes in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  const expected = new Map<string, number>()
  beforeAll(async () => {
    app = bothServers('duoryn-classes', FILES)
    both = await app.serve('classes', '')
  }, 600_000)
  afterAll(() => app?.end())

  test('what changes or is seen as a whole stays JavaScript, and nothing else', () => {
    const stays = both.log.split('JavaScript answers')[1]?.split('packaging')[0] ?? ''
    const named = [...stays.matchAll(/^\s+\/(\w+): /gm)].map(([, name = '']) => name)
    expect(named.sort()).toEqual(Object.keys(STAYS).sort())
  })
  for (const name of [...routes, ...Object.keys(STAYS)])
    test(`${name}: the same answers`, async () => {
      for (const query of QUERIES) {
        const right = await got(both.alone, `/${name}${query}`)
        expected.set(name + query, right.status)
        expect(await got(both.duo, `/${name}${query}`), query).toEqual(right)
      }
    })
  test('the program answers without the JavaScript', async () => {
    await both.withoutJavaScript(async () => {
      for (const name of routes)
        for (const query of QUERIES) {
          const init = { signal: AbortSignal.timeout(3000) }
          const { status } = await fetch(`${both.duo}/${name}${query}`, init).catch(() => ({
            status: 0,
          }))
          expect(status, name + query).toBe(expected.get(name + query) ?? 0)
        }
    })
  })
})
