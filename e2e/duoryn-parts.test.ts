/**
 * End-to-end: code that changes a part of an object where it is, in a server in Duoryn, where an object is a value and
 * each name has its own. What two names have stays JavaScript. Each answer is that of the app on Bun alone. Skipped
 * without the compiler (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'

/** What the program does itself. */
const WORKS: Readonly<Record<string, string>> = {
  field:
    "const o = { id: 1, address: { city: 'x', zip: 1 } }; o.address.city = q; o.address.zip += 2; o.address.zip++; return json(o)",
  deep: "const o = { a: { b: { c: 1, d: 'x' } } }; o.a.b.c = 5; o.a.b.d += q; return json(o)",
  index: 'const all = rows.map((r) => ({ ...r })); all[0]!.n = 9; all[1]!.n *= 3; return json(all)',
  indexq:
    'const all = rows.map((r) => ({ ...r })); const i = q.length; if (i < 3) all[i]!.n = 9; return json(all)',
  beyond: 'const all = rows.map((r) => ({ ...r })); all[q.length]!.n = 9; return json(all)',
  grid: 'const g = Array.from({ length: 3 }, () => new Array<number>(3).fill(0)); for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) g[y]![x] = y * 10 + x; g[1]![1]! += 5; return json(g)',
  grid2:
    'const g: number[][] = [[1, 2], [3, 4]]; for (let y = 0; y < g.length; y++) { for (let x = 0; x < g[y]!.length; x++) g[y]![x]! *= 2; g[y]!.push(y) } return json(g)',
  loop: 'const all = rows.map((r) => ({ ...r, total: 0 })); for (const r of all) r.total = r.n * 2; return json(all)',
  loopsum:
    "const all = rows.map((r) => ({ ...r, total: 0 })); let sum = 0; for (const r of all) { r.total = r.n * 2; if (r.kind === q) { r.name += '!'; continue } sum += r.total } return json({ sum, all })",
  foreach:
    'const all = rows.map((r) => ({ ...r, at: 0 })); all.forEach((r, i) => { r.at = i; r.name = r.name.toUpperCase() }); return json(all)',
  foreach2:
    'const all = rows.map((r) => ({ ...r })); all.forEach((r) => (r.n += 1)); return json(all)',
  nestedloop:
    "const o = { lines: rows.map((r) => ({ ...r, tags: ['t'] })), n: 0 }; for (const l of o.lines) { l.n *= 2; l.tags.push(q); o.n += l.n } return json(o)",
  loops2:
    'const os = [{ id: 1, lines: [{ n: 1 }, { n: 2 }] }, { id: 2, lines: [{ n: 3 }] }]; for (const o of os) for (const l of o.lines) l.n += o.id; return json(os)',
  view: 'const all = rows.map((r) => ({ ...r })); const first = all[0]!; first.n = 50; first.name += q; return json({ first, all })',
  viewfield:
    "const o = { address: { city: 'x' }, id: 1 }; const { id } = o; const a = o.address; a.city = q; return json([id, o])",
  viewafter:
    'const o = { a: { n: 1 }, b: 2 }; const a = o.a; a.n = 3; o.b = 4; a.n += o.b; return json({ o, n: a.n })',
  table:
    'const s: Record<string, { n: number; sum: number }> = {}; for (const r of rows) { s[r.kind] ??= { n: 0, sum: 0 }; s[r.kind]!.n++; s[r.kind]!.sum += r.n } return json(s)',
  tableview:
    'const s: Record<string, { n: number; sum: number }> = {}; for (const r of rows) { if (!s[r.kind]) s[r.kind] = { n: 0, sum: 0 }; const g = s[r.kind]!; g.n++; g.sum += r.n } return json(s)',
  mapset:
    'const m = new Map<string, { n: number; sum: number }>(); for (const r of rows) { if (!m.has(r.kind)) m.set(r.kind, { n: 0, sum: 0 }); const g = m.get(r.kind)!; g.n += 1; g.sum += r.n } return json([...m])',
  mapset2:
    'const m = new Map<string, { n: number }>(); for (const r of rows) { const g = m.get(r.kind); if (g) g.n += r.n; else m.set(r.kind, { n: r.n }) } return json([...m])',
  mapset3:
    'const m = new Map<string, { n: number }>(); for (const r of rows) { if (!m.has(r.kind)) m.set(r.kind, { n: 0 }); m.get(r.kind)!.n += r.n } return json([...m.entries()])',
  treestats:
    'const st = { total: 0, by: {} as Record<string, number>, names: [] as string[] }; for (const r of rows) { st.total += r.n; st.by[r.kind] = (st.by[r.kind] ?? 0) + r.n; st.names.push(r.name) } return json(st)',
  clone:
    'const all = structuredClone(rows); for (const r of all) r.n = 0; all[0]!.name = q; return json({ rows, all })',
  parsed:
    'const o = JSON.parse(\'{"id":1,"address":{"city":"x"},"more":true}\') as { id: number; address: { city: string } }; o.address.city = q; o.id++; return json(o)',
  spreadcopy:
    'const o = { ...rows[0]!, a: { x: 1 } }; const c = { ...o, a: { ...o.a } }; c.a.x = 5; c.n = 7; return json({ o, c })',
  sortview:
    'const all = rows.map((r) => ({ ...r })); all.sort((a, b) => b.n - a.n); all[0]!.n = 100; return json(all)',
  pushthen:
    'const out: { n: number }[] = []; for (const r of rows) { out.push({ n: r.n }); out[out.length - 1]!.n += 1 } return json(out)',
  pushedrow:
    'const all = rows.map((r) => ({ ...r })); const big: Row[] = []; for (const r of all) { r.n += 5; if (r.n > 6) big.push(r) } return json({ all, big })',
  mapafter:
    'const all = rows.map((r) => ({ ...r })); for (const r of all) r.n += 1; const names = all.filter((r) => r.n > 2).map((r) => r.name); return json({ names, all })',
  somewhile:
    'const all = rows.map((r) => ({ ...r, done: false })); while (all.some((r) => !r.done)) { const i = all.findIndex((r) => !r.done); all[i]!.done = true } return json(all)',
  countloop:
    'const all = rows.map((r) => ({ ...r })); for (let i = 0; i < all.length; i++) { const r = all[i]!; r.n += i } return json(all)',
  swap: 'const l = [1, 2, 3]; const t = l[0]!; l[0] = l[2]!; l[2] = t; return json(l)',
  carry:
    'const show = (x: { n: number }) => x; const all = rows.map((r) => ({ ...r })); all[0]!.n = 5; return json(show(all[0]!))',
  optionalset:
    'const o: { a?: { n: number }; b: number } = { b: 1 }; if (q) o.b = 2; return json(o)',
  nullset:
    'const o: { a: { n: number } | null; b: number } = { a: null, b: 1 }; if (q) { o.a = { n: 1 }; o.a.n = 2 } return json(o)',
  dateinside: 'const o = { at: new Date(0), n: { m: 1 } }; o.n.m = 4; return json(o)',
  tablemade:
    'const s: Record<string, { n: number }> = {}; for (const r of rows) { const g = (s[r.kind] ??= { n: 0 }); g.n += r.n } return json(s)',
  mapset4:
    'const m = new Map<string, { n: number }>(); for (const r of rows) { let g = m.get(r.kind); if (!g) { g = { n: 0 }; m.set(r.kind, g) } g.n += r.n } return json([...m])',
  mapset5:
    'const m = new Map<string, { n: number; all: string[] }>(); for (const r of rows) { const g = m.get(r.kind); if (!g) { m.set(r.kind, { n: 1, all: [r.name] }) } else { g.n++; g.all.push(r.name) } } return json([...m.values()].sort((a, b) => b.n - a.n))',
  take: 'const o = { id: 1, a: { n: 1 } }; const { id } = o; o.a.n = id + 5; return json(o)',
  matrix:
    'const m = [[1, 2, 3], [4, 5, 6]]; const t = m[0]!.map((_, x) => m.map((row) => row[x]!)); t[0]![0] = 9; return json({ m, t })',
  inc: "const c = { hits: { a: 0, b: 0 } }; for (const r of rows) { if (r.kind === 'a') c.hits.a++; else c.hits.b++ } return json(c)",
  textkey:
    'const c: Record<string, Record<string, number>> = {}; for (const r of rows) { c[r.kind] ??= {}; c[r.kind]![r.name] = (c[r.kind]![r.name] ?? 0) + 1 } return json(c)',
  tree: 'const all = [{ id: 1, up: 0, kids: [] as number[] }, { id: 2, up: 1, kids: [] as number[] }]; for (const r of all) { const at = all.findIndex((x) => x.id === r.up); if (at >= 0) all[at]!.kids.push(r.id) } return json(all)',
  tReadview: 'const o = { a: { n: 1 } }; const a = o.a; o.a.n = 8; return json(a)',
  tMoved:
    'const all = rows.map((r) => ({ ...r })); let i = 0; const r = all[i]!; i = 1; r.n = 31; return json([i, all])',
}

/** Two names for one object, or a place that gets another one meanwhile: only JavaScript shows a change in both. */
const STAYS: Readonly<Record<string, string>> = {
  swapview:
    'const l = rows.map((r) => ({ ...r })); const t = l[0]!; l[0] = l[2]!; l[2] = t; t.n = 99; return json(l)',
  groupsort:
    'const by: Record<string, Row[]> = {}; for (const r of rows) (by[r.kind] ??= []).push(r); for (const k of Object.keys(by)) by[k]!.sort((a, b) => b.n - a.n); return json(by)',
  tTake: 'const o = { id: 1, a: { n: 1 } }; const { a } = o; o.a.n = 5; return json({ a, o })',
  tRest:
    'const o = { id: 1, a: { n: 1 } }; const { id, ...more } = o; o.a.n = 5; return json({ id, more, o })',
  tMapold:
    'const m = new Map<string, { n: number }>(); for (const r of rows) { let g = m.get(r.kind); if (!g) { g = { n: 0 }; m.set(r.kind, g) } g.n += r.n; g = { n: 100 } } return json([...m])',
  tMadeold:
    'const s: Record<string, { n: number }> = {}; const a = (s.a ??= { n: 0 }); s.a = { n: 4 }; a.n = 7; return json({ s, a })',
  tShared: 'const a = { n: 1 }; const o = { a, b: 2 }; o.a.n = 5; return json({ a, o })',
  tItems: 'const x = { n: 1 }; const l = [x, x]; l[0]!.n = 7; return json({ l, x })',
  tFilled: 'const l = new Array<{ n: number }>(2).fill({ n: 0 }); l[0]!.n = 7; return json(l)',
  tFillrows: 'const g = new Array<number[]>(2).fill([0]); g[0]![0] = 7; return json(g)',
  tParam: 'const all = [...rows]; all[0]!.n = 9; return json({ rows, all })',
  tFilter:
    'const all = rows.map((r) => ({ ...r })); const some = all.filter((r) => r.n > 1); all[1]!.n = 50; return json({ some, all })',
  tFind:
    'const all = rows.map((r) => ({ ...r })); const one = all.find((r) => r.n > 1); all[1]!.n = 50; return json({ one, all })',
  tBefore:
    'const all = rows.map((r) => ({ ...r })); const one = all[0]!; const kept = [one]; all[0]!.n = 50; return json({ kept })',
  tReplaced:
    'const o = { a: { n: 1 } }; const a = o.a; o.a = { n: 5 }; a.n = 8; return json({ a, o })',
  tSorted:
    'const all = rows.map((r) => ({ ...r })); const one = all[0]!; all.reverse(); one.n = 77; return json(all)',
  tPushloop:
    'const all = rows.map((r) => ({ ...r })); const kept: Row[] = []; for (let i = 0; i < 2; i++) for (const r of all) { kept.push(r); r.n += 1 } return json(kept)',
  tPushtwice:
    'const all = rows.map((r) => ({ ...r })); const kept: Row[] = []; for (let i = 0; i < 2; i++) for (const r of all) { r.n += 1; kept.push(r) } return json(kept)',
  tSame: 'const o = { a: { n: 1 }, b: { n: 2 } }; o.a = o.b; o.a.n = 9; return json(o)',
  tMapsame: 'const all = rows.map((r) => r); all[0]!.n = 9; return json({ rows, all })',
  tClosure: 'const o = { a: { n: 1 } }; const get = () => o.a; o.a.n = 4; return json(get())',
  tNested: 'const inner = [1]; const g = [inner, [2]]; g[0]!.push(5); return json({ inner, g })',
  tSpread: 'const o = { a: { n: 1 } }; const c = { ...o }; c.a.n = 6; return json({ o, c })',
  tSpreadlist:
    'const l = rows.map((r) => ({ ...r })); const c = [...l]; l[0]!.n = 6; return json({ l, c })',
  tGetold:
    "const m = new Map<string, { n: number }>(); m.set('a', { n: 1 }); const old = m.get('a')!; m.set('a', { n: 2 }); old.n = 9; return json([old, ...m.values()])",
  tMapval:
    "const x = { n: 1 }; const m = new Map<string, { n: number }>(); m.set('a', x); m.get('a')!.n = 4; return json({ x })",
  tLoopset:
    "const all = rows.map((r) => ({ ...r })); for (const r of all) { all[1] = { name: 'new', kind: 'z', n: 0 }; r.n += 1 } return json(all)",
  tLoopgrow:
    'const all = rows.map((r) => ({ ...r })); for (const r of all) { r.n += 1; if (all.length < 5) all.push({ ...r }) } return json(all)',
  tIdent:
    'const all = rows.map((r) => ({ ...r })); const a = all[0]!; a.n = 3; return json([a === all[0], all.indexOf(a), all.includes(a)])',
  tCallback:
    'const all = rows.map((r) => ({ ...r })); const kept: Row[] = []; all.some((r) => { kept.push(r); return false }); all[0]!.n = 44; return json(kept)',
  tModule: 'const all = SHARED.map((r) => r); all[0]!.n += 1; return json(all)',
  tViewofview:
    'const o = { a: { b: { n: 1 } } }; const a = o.a; const b = a.b; a.b = { n: 5 }; b.n = 3; return json({ o, b })',
  tTernary:
    'const x = { n: 1 }; const o = { a: q ? x : { n: 2 } }; o.a.n = 6; return json({ x, o })',
  tShift:
    'const all = rows.map((r) => ({ ...r })); const r = all[1]!; all.shift(); r.n = 31; return json({ r, all })',
}

const code = (body: string): string => `import type { EndpointHandler } from 'fyrqo/router'
import { json } from 'fyrqo/server'
interface Row { name: string; kind: string; n: number }
${body.includes('SHARED') ? "const SHARED: Row[] = [{ name: 'one', kind: 'a', n: 1 }]\n" : ''}
export const GET: EndpointHandler = async (${/\bq\b/.test(body) ? '{ url }' : ''}) => {
  ${/\bq\b/.test(body) ? "const q = url.searchParams.get('q') ?? ''" : ''}
  ${body.includes('rows') ? "const rows: Row[] = [{ name: 'one', kind: 'a', n: 1 }, { name: 'two', kind: 'b', n: 2 }, { name: 'six', kind: 'a', n: 6 }]" : ''}
  ${body}
}
`

/** What an endpoint does with an order that it was sent, which may have more in it than its type says. */
const ORDERS: Readonly<Record<string, string>> = {
  orderField: "const o: Order = await ctx.request.json(); o.address.city = 'new'; return json(o)",
  orderLines:
    "const o = (await ctx.request.json()) as Order; for (const l of o.lines) { l.n *= 2; l.tags.push('t') } return json(o)",
  orderParsed:
    'const o = JSON.parse(await ctx.request.text()) as Order; o.lines[0]!.n = 5; o.id += 1; return json(o)',
  orderView:
    "const o: Order = await ctx.request.json(); const l = o.lines[1]!; l.name = l.name + '!'; l.n++; return json({ o, l })",
  orderZip: "const o: Order = await ctx.request.json(); o.address.zip ??= 'none'; return json(o)",
  orderKept:
    "const o: Order = await ctx.request.json(); const before = structuredClone(o); o.lines.push({ name: 'x', n: 0, tags: [] }); o.address = { city: 'c', zip: null }; return json({ before, o })",
  orderLineset:
    "const o: Order = await ctx.request.json(); o.lines[0] = { name: 'x', n: 0, tags: [] }; o.lines[0]!.n = 4; return json(o.lines)",
  orderGiven:
    "const o: Order = await ctx.request.json(); const p = { ...o, address: { ...o.address } }; p.address.city = 'p'; return json({ o, p })",
  orderCopied:
    'const o: Order = await ctx.request.json(); const lines = o.lines.map((l) => ({ ...l, total: 0 })); for (const l of lines) l.total = l.n * 3; return json({ lines, o })',
}

const order = (body: string): string => `import type { EndpointHandler } from 'fyrqo/router'
import { json } from 'fyrqo/server'
interface Line { name: string; n: number; tags: string[] }
interface Order { id: number; address: { city: string; zip: string | null }; lines: Line[] }
export const POST: EndpointHandler = async (ctx) => {
  ${body}
}
`

const line = (n: number, more: object = {}): object => ({ name: `l${n}`, n, tags: ['a'], ...more })
const SENT: readonly unknown[] = [
  { id: 1, address: { city: 'x', zip: null }, lines: [line(1), line(2)] },
  {
    extra: 1,
    id: 1,
    address: { street: 's', zip: '1', city: 'x' },
    lines: [line(1, { z: 1, a: null }), line(2, { 9: true })],
    more: [1],
  },
  { lines: [line(1)], id: 2, address: { city: 'x', zip: 'z' } },
  { id: 1, address: { city: 'x' }, lines: [line(1), line(2)] },
  { id: 'no', address: 1, lines: [] },
  [],
  null,
]

describe.skipIf(!hasDuoryn)('parts of objects that change in a server in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both

  beforeAll(async () => {
    const routes = (all: Readonly<Record<string, string>>, write: (body: string) => string) =>
      Object.entries(all).map(([name, body]) => [`src/routes/${name}/+server.ts`, write(body)])
    app = bothServers(
      'duoryn-parts',
      Object.fromEntries([...routes({ ...WORKS, ...STAYS }, code), ...routes(ORDERS, order)]),
    )
    both = await app.serve('parts', '')
  }, 600_000)
  afterAll(() => app?.end())

  test('the program does all but what two names have', () => {
    const stays = [
      ...both.log.split('Duoryn answers these too')[0]!.matchAll(/^ {2}\/(\S+): line/gm),
    ]
    expect(stays.map(([, name]) => name).sort()).toEqual(Object.keys(STAYS).sort())
  })

  for (const name of Object.keys({ ...WORKS, ...STAYS }))
    test(name, async () => {
      for (const query of ['', '?q=a', '?q=12-34', '?q=b'])
        expect(await got(both.duo, `/${name}${query}`), query).toEqual(
          await got(both.alone, `/${name}${query}`),
        )
    })

  for (const name of Object.keys(ORDERS))
    test(`an order: ${name}`, async () => {
      const headers = { 'content-type': 'application/json' }
      for (const sent of SENT) {
        const init = { method: 'POST', headers, body: JSON.stringify(sent) }
        expect(await got(both.duo, `/${name}`, init), init.body).toEqual(
          await got(both.alone, `/${name}`, init),
        )
      }
    })
})
