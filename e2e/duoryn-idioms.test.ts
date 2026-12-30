/**
 * End-to-end: everyday ways to write server code, in a server in Duoryn. Each has the same answer as from the app on Bun
 * alone, with the clocks of several places of the world. Skipped without the compiler (`FYRQO_DUORYN`) and where Duoryn has
 * no program for the system. `e2e/duoryn-zones.test.ts` has a Rust server beside the program.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'

const DATES = `const TIMES = ['2026-03-29T00:59:59Z', '2026-03-29T01:30:00Z', '2026-10-25T00:30:00Z', '2026-10-25T01:30:00Z', '1969-12-31T23:59:59.999Z', '0050-06-01T00:00:00Z', '1890-01-01T00:00:00Z', '2400-02-29T12:00:00Z', 'none']`
const ROWS = `interface Row { id: number; name: string; kind: string; n: number; note?: string }
const rows: Row[] = [
  { id: 1, name: 'pear', kind: 'a', n: 3 }, { id: 2, name: 'Äpfel', kind: 'b', n: 1, note: 'x' },
  { id: 3, name: 'fig', kind: 'a', n: 2 }, { id: 4, name: '\\u{1f34e}', kind: 'c', n: 2 },
  { id: 5, name: '\\uffee', kind: 'c', n: 3 }, { id: 6, name: 'fig', kind: 'b', n: 2 },
]`

/** The body of an endpoint by its path. \`q\` is the query. */
const COMPILED: Readonly<Record<string, string>> = {
  'table-calls': `${ROWS}
const ops = { add: (a: number, b: number) => a + b, sub: (a: number, b: number) => a - b, a: (a: number, b: number) => a * b }
const show = { text: (row: Row) => row.name.toUpperCase(), id: (row: Row) => '#' + row.id }
const op = q === 'a' ? 'sub' : 'add'
const as = q === 'n' ? 'id' : 'text'
const rules = [(row: Row) => row.id > 1, (row: Row) => row.name !== 'fig']
let n = 1
for (const name of ['add', 'sub', 'add'] as const) n = ops[name](n, 3)
return json([ops[op](4, 2), q in ops ? ops[q as 'a'](3, 5) : null, rows.map((row) => show[as](row)), rows.filter((row) => rules.every((rule) => rule(row))), rules[0]!(rows[0]!), n])`,
  'rules-named': `${ROWS}
const rules = [
  { name: 'id', ok: (row: Row) => row.id > 1 },
  { name: 'fig', ok: (row: Row) => row.name !== 'fig' },
]
const broken = rows.map((row) => rules.filter((rule) => !rule.ok(row)).map((rule) => rule.name))
const first = rules.find((rule) => !rule.ok(rows[q.length % rows.length]!))
const names: string[] = []
for (const { name, ok } of rules) if (rows.every((row) => ok(row))) names.push(name)
return json({ broken, first: first ? first.name : 'fine', names })`,
  'does-or-not': `${ROWS}
const out: string[] = []
const seen = new Set<string>()
let n = 0
const up = () => { n += 1 }
q === 'a' ? out.push('a') : q ? out.push('other') : null
rows.forEach((row) => row.id > 1 && out.push(row.name))
for (const row of rows) seen.has(row.name) || seen.add(row.name)
q && up()
q === 'n' ? up() : (n += 10)
return json([out, [...seen], n])`,
  'outer-loops': `${ROWS}
const out: string[] = []
all: for (const row of rows) {
  for (const tag of ['a', 'n', 'x']) {
    if (tag === q) continue all
    let i = 0
    while (true) {
      if (++i > 3) break
      if (row.id === 3 && tag === 'n') break all
      if (i === 2 && row.id === 2) continue all
    }
    out.push(row.id + tag + i)
  }
}
let n = 0
turns: for (let i = 0; i < 5; i++) {
  for (let k = 0; ; k++) {
    try { if (k > i) continue turns; if (i === 3) break turns } catch { n = -1 }
    n += k
  }
}
const first: string[] = []
rows.forEach((row) => { for (const other of rows) { if (other.id > row.id) return; first.push(row.name + other.id) } first.push('-') })
return json([out, n, first])`,
  'points-and-numbers': `const mail = q || 'someone@example.com'
const mask = (text: string) => text.replace(/^(.)(.*)(@.*)$/, (_all, a: string, b: string, c: string) => a + '*'.repeat(b.length) + c)
const texts = ['ff8000', 'a', '', 'Ä.ß', 'one, two', mail]
return json({
  masked: mask(mail),
  pairs: texts.map((text) => text.match(/../g)),
  firsts: texts.map((text) => text.replace(/^./, (c) => c.toUpperCase())),
  between: texts.map((text) => text.split(/.,/)),
  numbers: texts.map((text) => [+text, -text.length, +(text.length / 3).toFixed(2), +!text, +(text === 'a')]),
  found: +(mail.match(/[0-9]+/)?.[0] ?? '7') + 1,
})`,
  'maybe-json': `${ROWS}
const m = rows.map((row) => row.n).sort((a, b) => a - b).slice(q.length)
const mid = Math.floor(m.length / 2)
if (q === 'a') return json(m[99])
if (q === 'n') return json(undefined, { status: 203 })
return json(m.length % 2 ? m[mid] : ((m[mid - 1] ?? 0) + (m[mid] ?? 0)) / 2)`,
  slug: `const slug = (title: string) => title.normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
const plain = (text: string) => text.normalize('NFD').replace(/\\p{M}/gu, '')
return json(['Crème Brûlée & Co.', 'Ελλάδα Ώρα', 'Đặng Thị Ngọc Trâm', 'Ёлка', 'ÅÄÖ ßøł', '東京 2026', 'n\\u0303o\\u0308 e\\u0323\\u0302', '\\u{1f34e} ok', q].map((title) => [slug(title), plain(title)]))`,
  'sort-named': `${ROWS}
const byName = (a: Row, b: Row) => (a.name < b.name ? -1 : 1)
const byN = (a: Row, b: Row) => a.n - b.n || b.id - a.id
const own = [...rows]
own.sort(q === 'a' ? byName : byN)
return json([rows.toSorted(byName), rows.filter((row) => row.n > 1).sort(byN), own])`,
  'sort-table': `${ROWS}
const down = q === 'n'
const byId = (a: Row, b: Row) => (down ? b.id - a.id : a.id - b.id)
const ways = { id: byId, name: (a: Row, b: Row) => (a.name < b.name ? -1 : 1), 'by-kind': (a: Row, b: Row) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : a.n - b.n) }
const by = q === 'a' ? 'name' : q === 'n' ? 'id' : 'by-kind'
return json([[...rows].sort(ways[by]), rows.toSorted(ways['by-kind']), [...rows].sort(ways.id)])`,
  'sort-picked': `${ROWS}
const ways: Record<string, (a: Row, b: Row) => number> = { a: (a, b) => (a.name < b.name ? -1 : 1), n: (a, b) => b.n - a.n }
const way = ways[q]
if (!way) return json({ known: Object.keys(ways) }, { status: 400 })
return json([[...rows].sort(way), [...rows].sort(ways[q] ?? ways.n)])`,
  'sort-numbers': `const up = (a: number, b: number) => a - b
const ways: Record<string, (a: number, b: number) => number> = { a: up, n: (a, b) => b - a }
const all = [10, 9, 1, -2, 0.5, 100, 1e21]
return json([[...all].sort(ways[q]), [...all].sort(), all.toSorted(up)])`,
  'date-parts': `${DATES}
return json(TIMES.map((t) => { const d = new Date(t); return [d.getFullYear(), d.getMonth(), d.getDate(), d.getDay(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds(), d.getTimezoneOffset()] }))`,
  'date-made': `const all = [new Date(2026, 2, 29, 2, 30), new Date(2026, 9, 25, 2, 30), new Date(2026, 0), new Date(99, 11, 31), new Date(2026, 13, -5, 30, 61, 61, 1001), new Date(2026, Number.NaN)]
return json(all.map((d) => d.getTime()))`,
  'date-set': `${DATES}
return json(TIMES.map((t) => {
  const a = new Date(t); a.setDate(a.getDate() + 30)
  const b = new Date(t); b.setUTCMonth(b.getUTCMonth() + 1, 1); b.setUTCHours(0, 0, 0, 0)
  const c = new Date(t); c.setHours(2, 30); c.setFullYear(2024)
  const e = new Date(t); e.setTime(e.getTime() + 1.5); e.setMinutes(-1)
  return [a.getTime(), b.getTime(), c.getTime(), e.getTime()]
}))`,
  sorted: `${ROWS}
const names = (all: Row[]): number[] => all.map((row) => row.id)
return json([
  names([...rows].sort((a, b) => (a.name < b.name ? -1 : 1))), names([...rows].sort((a, b) => (a.name > b.name ? 1 : -1))),
  names([...rows].sort((a, b) => (a.name < b.name ? 1 : -1))), names([...rows].sort((a, b) => (a.name > b.name ? -1 : 1))),
  names(rows.toSorted((a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0))),
  names(rows.toSorted((a, b) => (a.kind === b.kind ? b.n - a.n : a.kind < b.kind ? -1 : 1))),
  names(rows.toSorted((a, b) => b.n - a.n || (a.name < b.name ? -1 : 1))),
  names(rows.toSorted((a, b) => { if (a.kind < b.kind) return 1; if (a.kind > b.kind) return -1; return 0 })),
])`,
  taken: `const list = [1, 2, 3, 4, 5, 6]
const last = list.pop(); const first = list.shift(); const none: number[] = []; const nothing = none.pop()
const a = [1, 2, 3, 4]; a.splice(1, 2, 9, 8, 7); const b = [1, 2, 3, 4]; b.splice(-1); const c = [1, 2, 3, 4]; c.splice(1, -2, 5); const e = [1, 2]; e.splice(9, 1, ...a)
const queue = [3]; const seen: number[] = []; while (queue.length > 0) { const next = queue.shift(); if (next === undefined) break; seen.push(next); if (next > 0) queue.push(next - 1) }
return json({ last, first, nothing: nothing ?? 'none', list, a, b, c, e, seen })`,
  spread: `const n = Number(q)
return json([{ a: 1, ...(n > 1 && { b: n }) }, { a: 1, ...(n > 1 ? { b: 2, c: 'x' } : { c: 'y' }) }, { ...(q ? { q } : {}), z: 1 }, { ...{ a: 1 }, ...(q ? { b: 1 } : {}), c: 2 }])`,
  groups: `${ROWS}
const plain = new Map<string, number[]>(); for (const row of rows) { const list = plain.get(row.kind) ?? []; list.push(row.id); plain.set(row.kind, list) }
const made = new Map<string, number[]>(); for (const row of rows) { let list = made.get(row.kind); if (!list) { list = []; made.set(row.kind, list) } list.push(row.id) }
const short = new Map<number, string[]>(); for (const row of rows) { let list = short.get(row.n); if (!list) short.set(row.n, (list = [])); list.push(row.name) }
const either = new Map<string, Row[]>(); for (const row of rows) { const list = either.get(row.name); if (list) list.push(row); else either.set(row.name, [row]) }
const asked = new Map<string, number[]>(); for (const row of rows) { if (!asked.has(row.kind)) asked.set(row.kind, []); asked.get(row.kind)!.push(row.id) }
const some = new Map<string, number[]>(); some.set('a', []); for (const row of rows) some.get(row.kind)?.push(row.id)
return json({ plain: [...plain], made: [...made], short: [...short], either: [...either], asked: [...asked].map(([kind, all]) => kind + all.join()), some: [...some], sizes: [plain.size, short.size] })`,
  chosen: `${ROWS}
const by = q === '2' ? 'kind' : 'name'
const order = (all: Row[], key: 'name' | 'kind', down = false): number[] => all.toSorted((a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0) * (down ? -1 : 1)).map((row) => row.id)
const asked: { sort: 'id' | 'n'; keys: ('name' | 'kind')[] } = { sort: q === 'abc' ? 'n' : 'id', keys: ['kind', 'name'] }
return json([[...rows].sort((a, b) => (a[by] < b[by] ? -1 : 1)).map((row) => row[by]), order(rows, by), order(rows, 'kind', true),
  rows.map((row) => row[asked.sort]), rows.toSorted((a, b) => b[asked.sort] - a[asked.sort]).map((row) => row.name), asked.keys.map((key) => rows[0]?.[key] ?? '')])`,
  directions: `${ROWS}
const down = q === '2'; const way = q === 'abc' ? -1 : q === '' ? 0 : 1; const asked = { way: down ? -1 : 1, down }
const ids = (all: Row[]): number[] => all.map((row) => row.id)
const by = q === 'abc' ? 'name' : 'kind'
const own = [...rows]; own.sort((a, b) => (a.n - b.n) * way)
return json([ids(rows.toSorted((a, b) => (down ? b.n - a.n : a.n - b.n))), ids(rows.toSorted((a, b) => (a.n - b.n) * way)), ids([...rows].sort((a, b) => way * (a.n - b.n))),
  ids(rows.toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) * (down ? -1 : 1))), ids(rows.toSorted((a, b) => (a[by] < b[by] ? -1 : 1) * asked.way)),
  ids(rows.toSorted((a, b) => (a.n - b.n) * asked.way || b.id - a.id)), ids(rows.toSorted((a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0) || (a.id - b.id) * way)),
  ids(rows.filter((row) => row.id > 1).sort((a, b) => (asked.down ? (a.name < b.name ? 1 : -1) : a.id - b.id))), ids(own), ids(rows)])`,
  patched: `${ROWS}
const patch: Partial<Row> = { ...(q.includes('n') ? { n: 9 } : {}), ...(q.includes('t') ? { note: 'new' } : {}), ...(q.includes('m') ? { name: '' } : {}) }
const [first, second] = [rows[0]!, rows[1]!]
const next = { ...first, ...patch }
const typed: Row = { ...second, ...patch }
const options: { limit?: number; sort?: string } = { ...(q.includes('n') ? { limit: 0 } : {}), ...(q.includes('t') ? { sort: '' } : {}) }
const settings = { limit: 10, sort: 'id', ...options }
return json({
  direct: json({ ...first, ...patch }).status, next, typed, over: { ...first, ...patch }, last: { ...second, ...patch, id: 7 },
  under: { ...patch, ...second }, list: rows.map((row) => (row.id < 3 ? { ...row, ...patch } : row)), defaults: rows.map((row) => ({ note: 'none', ...row })),
  settings, sum: settings.limit + settings.sort, names: [next.name, typed.note ?? 'no'], text: JSON.stringify({ limit: 10, ...options, page: 1 }),
})`,
  leftout: `${ROWS}
const patch: Partial<Row> = {}
if (q.includes('m')) patch.name = 'new'
if (q.includes('t')) patch.note = q
if (q.includes('n')) patch.n = 0
if (q.includes('a')) patch.id = 9
patch.kind ??= 'z'
const read = JSON.parse('{"note":"r","id":5}') as Partial<Row>
if (q.includes('n')) read.n = 1
if (q.includes('t')) delete read.note
const has = (row: Partial<Row>) => ({ keys: Object.keys(row), entries: Object.entries(row).map(([name, value]) => name + '=' + value), size: Object.values(row).length, note: 'note' in row, n: 'n' in row, name: Object.hasOwn(row, 'name') })
const one: { a?: number; b: string; c?: string[] } = q ? { b: 'x', c: [q] } : { a: 1, b: 'y' }
const names: Row = { n: 1, kind: 'k', name: q, id: 2 }
const all: Record<string, boolean> = {}
for (const [name, value] of Object.entries(patch)) if (value !== '') all[name] = true
return json({ patch, read, next: { ...rows[0]!, ...patch }, last: { ...rows[1]!, ...read, name: 'end' }, has: [has(patch), has(read), has(rows[1]!), has(names)], one, keys: Object.keys(one), names, text: JSON.stringify(patch), empty: Object.keys(patch).length === 1, all, own: { all, ...patch } })`,
  tree: `interface Comment { id: number; text: string; replies: Comment[]; by?: string }
interface Folder { name: string; files: number[]; folders: Record<string, Folder>; up: { of: Folder | null } }
const all = [{ id: 1, parent: 0 }, { id: 2, parent: 1 }, { id: 3, parent: 1 }, { id: 4, parent: 3 }, { id: 5, parent: 0 }]
const under = (parent: number): Comment[] => all.filter((row) => row.parent === parent).map((row) => ({ id: row.id, text: q + row.id, replies: under(row.id), ...(row.id > 3 ? { by: 'x' } : {}) }))
const count = (list: Comment[]): number => list.reduce((sum, one) => sum + 1 + count(one.replies), 0)
const deepest = (one: Comment): number => 1 + Math.max(0, ...one.replies.map(deepest))
const comments = under(0)
const read = JSON.parse('{"replies":[{"text":"in","id":2,"replies":[],"more":1}],"id":1,"text":"out"}') as Comment
const folder: Folder = { name: 'a', files: [1], folders: { b: { name: 'b', files: [], folders: {}, up: { of: null } } }, up: { of: { name: 'c', files: [q.length], folders: {}, up: { of: null } } } }
return json({ comments, count: count(comments), deepest: comments.map(deepest), read, folder, text: JSON.stringify(folder.folders), first: { ...comments[0]!, text: 'new' } })`,
  chain: `interface A { id: number; next?: A }
interface B { id: number; next: B | null }
interface C { id: number; kids: C[] }
interface D { kids: D[]; id: number }
const last = (a: A): number => (a.next ? last(a.next) : a.id)
const a: A = q ? { id: 1, next: { id: 2, next: { id: q.length } } } : { id: 1 }
let b: B = { id: 1, next: null }
for (let i = 2; i < 5; i++) b = { id: i, next: b }
const c: C = { id: 1, kids: [{ id: 2, kids: [] }] }
const d: D = c
return json({ last: last(a), a, b, c, d, under: b.next?.next?.id ?? null })`,
  withitem: `${ROWS}
const at = rows.findIndex((row) => row.name === q)
const list = at < 0 ? rows : rows.with(at, { ...rows[at]!, name: 'z' })
return json([list, rows.with(1, rows[0]!).length, [1, 2, 3].with(q.length % 3, 9), rows.map((row) => row.id)])`,
  labels: `type State = 'open' | 'closed' | 'late'
const LABELS: Record<State, string> = { open: 'Open', closed: 'Closed', late: 'Late' }
const COUNTS: { b: number; a: number } = { a: 1, b: 2 }
const states: State[] = ['late', 'open']
return json({ LABELS, COUNTS, all: states.map((state) => ({ state, label: LABELS[state] })), entries: Object.entries(LABELS).map(([name, label]) => name + label), keys: Object.keys(COUNTS), more: { ...COUNTS, c: 3 }, texts: JSON.stringify(LABELS), sum: Object.values(COUNTS).reduce((a, b) => a * 10 + b, 0), is: q in LABELS, one: LABELS[q === 'n' ? 'closed' : 'open'] })`,
  mixed: `${ROWS}
const line = (row: Row): string => [row.id, row.name, row.note ?? '', row.n > 1].join(',')
const all = [1, 'a', true, q]
const seen: string[] = []; for (const one of [2, 'b', q]) seen.push(typeof one + one)
const none = [q || null, 1, undefined, 'x']
return json([rows.map(line), [rows[1]?.id, rows[1]?.note].join('|'), all.map((one) => String(one)), all.filter((one) => typeof one === 'string').length,
  all.includes('a'), all.includes(1), seen, none.join('-'), none.filter((one) => one !== null && one !== undefined).map(String), [...all, 2], [q, 1].some((one) => one === '2')])`,
  'groups-none': `const by = new Map<string, number[]>(); by.set('2', []); by.get(q)!.push(3); return json([...by])`,
  cases: `let n = 0; let t = ''
switch (q) { case '2': n += 1; case 'abc': n += 10; break; case '': n = 5 }
switch (q) { case '2': t += 'a'; case 'abc': t += 'b'; default: t += 'c'; case '': t += 'd' }
for (const k of [1, 2, 3]) { switch (k) { case 1: t += 'x'; case 2: t += k; continue; default: t += '-' } t += '.' }
return json({ n, t })`,
  numbers: `return json([[...Array(3).keys()], [...Array(3).keys()].map((n) => n * 2), Array.from(Array(2).keys())])`,
  rest: `${ROWS}
const { id, kind, ...others } = { id: 1, kind: 'a', name: q, tags: [q] }
return json({ id, kind, others, names: Object.keys(others) })`,
  reduced: `${ROWS}
const sums = rows.reduce<Record<string, number>>((all, row) => { if (row.n === 1) return all; all[row.kind] = (all[row.kind] ?? 0) + row.n; return all }, {})
const names = rows.reduce<string[]>((all, { name }, i) => { if (i % 2) all.push(name); return all }, [])
return json({ sums, names, n: rows.length })`,
  dedupe: `${ROWS}
const seen = new Set<string>(); const kinds = new Set<string>(); const late = new Set<number>()
const names = rows.filter((row) => !seen.has(row.name) && seen.add(row.name)).map((row) => row.id)
const first = rows.filter((row) => (kinds.has(row.kind) ? false : kinds.add(row.kind))).map((row) => row.id)
const every = rows.every((row) => row.n > 1 && late.add(row.id))
return json({ names, first, every, late: [...late], seen: seen.size, kinds: [...kinds] })`,
  'dedupe-block': `${ROWS}
const seen = new Set<string>([q]); const bad: string[] = []
const list = rows.filter((row) => { const key = row.kind; if (seen.has(key)) return false; seen.add(key); return true })
const ok = rows.some((row) => { if (row.name === q) return true; bad.push(row.name); return false })
return json([list.map((row) => row.id), [...seen], ok, bad])`,
  gathered: `${ROWS}
const byId = rows.reduce((all, row) => all.set(row.id, row.name), new Map<number, string>())
const counts = rows.reduce((all, { kind }) => all.set(kind, (all.get(kind) ?? 0) + 1), new Map<string, number>())
const some = rows.reduce((all, row) => { if (row.name === q) return all; return all.add(row.kind).add(row.name) }, new Set<string>().add('z'))
return json([[...byId], Object.fromEntries(counts), counts.size, some.size, [...rows.reduce((all, row) => all.add(row.n), new Set<number>())]])`,
  counted: `${ROWS}
const counts = { a: 0, b: 0, c: 0 }; const lists: Record<'a' | 'b' | 'c', number[]> = { a: [], b: [], c: [] }
const all = { by: { a: 1.5, b: 0, c: 0 }, n: 0 }
const isKind = (kind: string): kind is 'a' | 'b' | 'c' => kind === 'a' || kind === 'b' || kind === 'c'
for (const { kind, n, id } of rows) if (isKind(kind)) { counts[kind]++; lists[kind].push(id); all.by[kind] += n; all.n++ }
const key: 'a' | 'b' = q === 'x' ? 'a' : 'b'; counts[key] = q.length
return json({ counts, lists, all })`,
  replacer: `const vars: Record<string, string> = { name: q, two: '2' }
const fill = (t: string) => t.replace(/\\{(\\w+)\\}/g, (all, key: string) => vars[key] ?? all)
const camel = (_: string, letter: string): string => letter.toUpperCase()
const plain = (): string => '_'
return json([fill('{name}, {none} and {two}'), 'a-bc-d'.replace(/-(\\w)/g, camel), ('12px ' + q).replace(/(\\d)(\\d)/, (_, a, b) => b + a), q.replace(/([a-z])/g, (one, same) => one + same), 'x-y'.replace(/-/g, () => '+'), 'x-y'.replace(/-/, plain)])`,
  'replace-by': `return json(['a-bc-d'.replace(/-(\\w)/g, upper), ('12px ' + q).replace(/(\\d)(\\d)/, turned), 'x-y'.replace(/-/, line)])`,
  // A row that a `Partial` was spread over keeps the order of its fields, and one from outside has more than its type.
  'rest-of': `type Item = { id: number; name: string; price?: number; tags: string[] }
const items: Item[] = [{ id: 1, name: 'a', tags: ['x'] }, { id: 2, name: 'b', price: 3, tags: [] }]
const patch: Partial<Item> = q ? { price: q.length } : {}
const next = items.map((item) => (item.id === 1 ? { ...item, ...patch } : item))
const given = JSON.parse('{"secret":"s","x":' + q.length + ',"id":7,"more":[1,2],"in":{"b":[2]}}') as { id: number; secret: string; more: number[] }
const { secret, ...safe } = given; const { price, ...bare } = next[0] ?? { id: 0, name: '', tags: [] }
return json({ next: next.map(({ tags, ...rest }) => ({ ...rest, count: tags.length })), left: next.map(({ name, ...rest }) => rest), safe, both: { ...safe, hidden: secret.length }, keys: Object.keys(safe), bare, price: price ?? null })`,
  'same-json': `${ROWS}
return json([JSON.stringify(rows[0]) === JSON.stringify(rows[1]), JSON.stringify(rows[0]).length])`,
  months: `${ROWS}
const by = new Map<string, number[]>(); const low = new Map<string, string[]>()
for (const row of rows) { const l = by.get(row.name.slice(0, 2)); if (l) l.push(row.id); else by.set(row.name.slice(0, 2), [row.id]) }
for (const row of rows) { let l = low.get(\`\${row.kind.toUpperCase()}-\${q}\`); if (!l) { l = []; low.set(\`\${row.kind.toUpperCase()}-\${q}\`, l) } l.push(row.name) }
return json([[...by], [...low]])`,
  chained: `const m = new Map<string, number>().set('a', 1).set(q, 2); m.set('b', 3).set('a', q.length)
const s = new Set([1]).add(2).add(q.length); s.add(7).add(1)
return json([[...m], [...s]])`,
  deleted: `const s = new Set(['a', 'b']); if (!s.delete(q)) s.add(q)
const m = new Map([['a', 1], ['2', 2]]); const had = m.delete(q); const size = m.size
const gone = (key: string): string => { const own = new Set(['a']); if (own.delete(key)) return 'gone' + own.size; return 'none' + own.size }
return json([[...s], had, size, gone(q), gone('a')])`,
  'taken-out': `const list = [1, 2, 3, 4]; const n = list.push(q.length, 6); const cut = list.splice(1, 2)
const at = list.indexOf(4); const [one] = list.splice(at, 1); const m = list.unshift(0); const rest = list.splice(-1)
return json({ n, cut, one: one ?? null, m, rest, list })`,
  'by-name': `${ROWS}
const check = (row: Row, at: number): void => { if (row.n > 2 && at > 3 && q === '2') throw new Error(row.name) }
let said = 'fine'
try { rows.forEach(check) } catch (e) { said = e instanceof Error ? e.message : '' }
return json({ said, last: rows.findLast((row) => row.kind === 'a')?.id, none: rows.findLast(({ id }) => id > 9) ?? null })`,
  enums: `const level = q === 'x' ? Level.High : Level.Low
const label = (l: Level): string => { switch (l) { case Level.Low: return 'low'; case Level.High: return 'high'; default: return 'none' } }
const kind: Kind = q === 'a' ? Kind.Open : Kind.Closed
const row: { kind: Kind; level?: Level } = { kind, level }
return json({ level, name: label(level), row, is: kind === Kind.Open, all: Object.values(Kind), keys: Object.keys(Kind), levels: Object.keys(Level), Kind, Level, mixed: [Mixed.None, Mixed.One, Mixed['two words']], Same, own: Own.B + Own.A, up: Kind[q === 'a' ? 'Open' : 'Closed'], from: Object.values(Kind).find((k) => k === q) ?? 'none' })`,
  whole: `const row: shop.Row = { id: q.length, name: q, level: shop.Level.High }
const all: number[] = [1, 2].map((n) => shop.twice(n)).concat([3].map(shop.twice))
const shopping = { shop: 1 }
let said = ''
try { shop.check(row) } catch (e) { said = e instanceof shop.Wrong ? e.message + e.code : 'other' }
return json({ total: shop.total([row, row]), all, said, rate: shop.RATE, label: shop.LABELS.high, none: shop.LABELS[q] ?? null, shopping: shopping.shop, high: row.level === shop.Level.High, waited: await shop.later(q), has: shop.KNOWN.has(q) })`,
  waited: `await Promise.resolve(); const n = await Promise.resolve(q.length); return json(n)`,
  swapped: `${ROWS}
let first = q; let second = 'b'; const list = [...rows]
;[first, second] = [second, first]
for (let i = list.length - 1; i > 0; i--) { const j = (i * 7) % (i + 1); [list[i], list[j]] = [list[j]!, list[i]!] }
let [a, b] = [1, 1]; for (let i = 0; i < 20; i++) [a, b] = [b, a + b]
return json({ first, second, ids: list.map((row) => row.id), a, b, back: rows.reduceRight((all, row) => all + row.id, q) })`,
  assigned: `${ROWS}
const base = { page: 1, size: 20, q: 'none' }
return json([Object.assign({}, base, { q }), Object.assign({ z: 1 }, rows[1]!, { id: 7 }), base])`,
  finally: `let steps = ''
try { steps += 'a'; if (q === 'x') throw new Error('no') } catch { steps += 'b' } finally { steps += 'c' }
for (const n of [1, 2, 3]) { try { for (const m of [1, 2]) { if (m === n) break; steps += m } } finally { steps += n } }
try { try { if (q === 'x') throw new Error('in'); steps += 'd' } finally { steps += 'e' } } catch (e) { steps += e instanceof Error ? e.message : '' }
return json(steps)`,
  base64: `return json([btoa('a' + q.length), btoa('\\u00e4\\u00ff'), atob('aGVsbG8='), atob('5P8'), atob(''), btoa('')])`,
  uri: `return json([decodeURIComponent('a%20b%C3%A4%F0%9F%8D%8E+c'), decodeURIComponent(q)])`,
  codes: `const t = 'a\\u00e4\\u{1f34e}'
return json([0, 1, 2, 3, 4, -1, 1.7, Number.NaN].map((i) => [t.charCodeAt(i), t.codePointAt(i) ?? null]).concat([[q.charCodeAt(0), t.codePointAt(2) ?? 0]]))`,
  indented: `return new Response([JSON.stringify({ a: [], b: {}, c: [1, [2, { d: 'x"[{,:' }]], e: q, f: null }, null, 2), JSON.stringify([q], null, '--'), JSON.stringify('x', null, 4), JSON.stringify([1], null, 0), JSON.stringify([1], null, 99)].join('\\n'))`,
  copies: `${ROWS}
const own = structuredClone({ a: [1, 2], q }); own.a.push(3)
const waited = await Promise.resolve(own.a.length)
let keys = ''; for (const key in own) keys += key
const now = (() => (q ? 'yes' : 'no'))()
return json({ own, waited, keys, now, filled: new Array(3).fill(0), texts: Array(2).fill('x') })`,
  parsed: `const v: { a: number; b?: string[] } = JSON.parse('{"b":["x"],"a":1,"c":3}'); const list = JSON.parse('[1,2]') as number[]
return json({ a: v.a, b: v.b?.length, sum: list.reduce((a, b) => a + b, 0) })`,
}

/** The same, for which the JavaScript has to take over with some of the queries. */
const SOMETIMES: Readonly<Record<string, string>> = {
  'parsed-wrong': `try { const v: { a: number } = JSON.parse(q); return json(v.a + 1) } catch { return json('no JSON') }`,
  'decoded-wrong': `try { return json(decodeURIComponent(q)) } catch { return json('no text') }`,
  'atob-wrong': `try { return json(atob(q)) } catch { return json('no base64') }`,
  'btoa-wrong': `try { return json(btoa(q)) } catch { return json('too large') }`,
}

/** What each writes to the log, with the same line from both servers. */
const LOGS: Readonly<Record<string, string>> = {
  'log-one': `console.log('asked', q, 1.5, true, null, undefined); console.warn('slow'); return json(1)`,
  'log-places': `console.info('%s took %d ms (100%%), %j', q, 12, { a: [1] }, 'more'); console.debug(); return json(1)`,
  'log-over': `console.log('before ' + q); return json(q.slice(0, 1))`,
  'log-long': `for (let i = 0; i < 3; i++) console.log(String(i).repeat(30_000)); return json(1)`,
  'log-error': `try { if (q) throw new Error('wrong ' + q) } catch (e) { console.error('failed:', e instanceof Error ? e.message : '') } return json(1)`,
}

const QUERIES = [
  '',
  '?q=a',
  '?q=n',
  '?q=tm',
  '?q=ntm',
  '?q=x',
  '?q=12',
  '?q=%7B%22a%22%3A1%7D',
  '?q=%25E4',
  '?q=aGk',
  '?q=%F0%9F%8D%8Eb',
]

const endpoint = (body: string): string => `import type { EndpointHandler } from 'fyrqo/router'
import { json } from 'fyrqo/server'
export const GET: EndpointHandler = async (ctx) => {
  const q = ctx.url.searchParams.get('q') ?? ''
  void q
  ${body.replaceAll('\n', '\n  ')}
}
`
const all = { ...COMPILED, ...SOMETIMES, ...LOGS }
const ENUMS = `export enum Level { Low, High = 5, Top }
export enum Kind { Open = 'open', Closed = 'closed' }
export const enum Mixed { None = '', One = 1, 'two words' = 'x' }
export enum Same { B = 3, A = 3, C = 1 }
`
const FILES: Record<string, string> = Object.fromEntries(
  Object.entries(all).map(([name, body]) => [`src/routes/${name}/+server.ts`, endpoint(body)]),
)
FILES['src/enums.ts'] = ENUMS
FILES['src/shop.ts'] = `import { Level } from './enums'
export { Level } from './enums'
export interface Row { id: number; name: string; level: Level }
export const RATE = 1.5
export const LABELS: Record<string, string> = { high: 'High', a: 'A' }
export const KNOWN = new Set(['a', 'x'])
export class Wrong extends Error { constructor(message: string, readonly code: number) { super(message) } }
export const twice = (n: number): number => n * 2
export const total = (rows: Row[]): number => rows.reduce((sum, row) => sum + row.id * RATE + (row.level === Level.High ? 1 : 0), 0)
export function check(row: Row): void { if (row.name !== 'a') throw new Wrong('not ' + row.name, 7) }
export const later = async (text: string): Promise<string> => text + '!'
`
FILES['src/routes/whole/+server.ts'] =
  `import * as shop from '../../shop'\n${endpoint(COMPILED.whole ?? '')}`
FILES['src/routes/replace-by/+server.ts'] =
  `const upper = (_: string, letter: string) => letter.toUpperCase()
function turned(_: string, a: string, b: string): string { return b + a }
const line = () => '_'
${endpoint(COMPILED['replace-by'] ?? '')}`
FILES['src/routes/enums/+server.ts'] = `import { Kind, Level, Mixed, Same } from '../../enums'
enum Own { A = 2, B }
${endpoint(COMPILED.enums ?? '')}`

for (const zone of ['UTC', 'Europe/Berlin', 'America/St_Johns', 'Asia/Kolkata'])
  describe.skipIf(!hasDuoryn)(`everyday code in Duoryn, in ${zone}`, () => {
    let app: ReturnType<typeof bothServers>
    let both: Both
    beforeAll(async () => {
      app = bothServers('duoryn-idioms', FILES)
      both = await app.serve('idioms', '', { TZ: zone })
    }, 600_000)
    afterAll(() => app?.end())

    test('all of it is compiled', () => {
      expect(both.log.split('JavaScript answers')[1]?.split('packaging')[0] ?? '').toBe('')
    })
    for (const name of Object.keys(all))
      test(`${name}: the same answers`, async () => {
        for (const query of QUERIES)
          expect(await got(both.duo, `/${name}${query}`), query).toEqual(
            await got(both.alone, `/${name}${query}`),
          )
      })
    test('the program answers without the JavaScript', async () => {
      await both.withoutJavaScript(async () => {
        for (const name of Object.keys({ ...COMPILED, ...LOGS })) {
          // Long ago, zones were apart by seconds, and of years far away only the JavaScript knows.
          // A list that is not there is an error of JavaScript.
          if (name.startsWith('date-') || name === 'groups-none') continue
          const init = { signal: AbortSignal.timeout(3000) }
          expect((await fetch(`${both.duo}/${name}?q=a`, init)).status, name).toBe(200)
        }
      })
    })
    test('each line is in the log once', async () => {
      await Bun.sleep(100)
      const lines = ({ out, err }: { out: string; err: string }): string[] =>
        [...out.split('\n'), ...err.split('\n')]
          .filter((line) => !/listen|^\[fyrqo\]|^\s*$|^\s+at /.test(line))
          .sort()
      const { alone, duo } = both.written()
      const extra = lines(duo)
      // The test before this one asked the program alone.
      for (const line of lines(alone)) {
        const at = extra.indexOf(line)
        if (at < 0) expect(extra.map((one) => one.slice(0, 100))).toContain(line.slice(0, 100))
        extra.splice(at, 1)
      }
      expect(extra.length).toBe(8)
    })
  })
