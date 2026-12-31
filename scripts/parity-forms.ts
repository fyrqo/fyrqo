/** Programs with enums, functions that take any number of values, dates, hashes and tags, for `rust-parity-values.ts`. */

/** What stands at the top of the file. */
export const FORMS_AROUND = `
import { createHash, createHmac } from 'node:crypto'
enum Level { Low, High = 5, Top, Name = 'name' }
enum Right { Read = 1 << 0, Write = 1 << 1, All = Read | Write | (1 << 4), Less = All - 1 }
export const START = 1767225600000
function count(first, ...others) { return [first, others.length, others] }
const cx = (...names) => names.filter(Boolean).join(' ')
const sql = (parts, ...given) => [parts.join('?'), parts.length, given]
const ROWS = [{ id: 1, name: 'ä', tags: ['x'] }, { id: 2, name: 'b', tags: [] }]
const ops = {
  limit: 2,
  names: { long: 'maximum', of: (n) => \`#\${n}\`, deep: { twice: (n) => n * 2, zero: 0 } },
  find(id) { return ROWS.find((row) => row.id === id) },
  all: () => ROWS.slice(0, ops.limit),
  label(id, or = 'none') { return this.find(id)?.name ?? \`\${or} of \${this.limit}\` },
  later: async (n) => ops.names.deep.twice(n) + ops.names.deep.zero,
  async sum(...ns) { let all = 0; for (const n of ns) all += await this.later(n); return all },
  down(n) { return n <= 0 ? [] : [n, ...this.down(n - 1)] },
  steps: async (n) => (n <= 0 ? 0 : 1 + (await ops.steps(n - 1))),
  fail(n) { if (n > 0) throw new Error(\`no \${n}\`); return n },
}
const SUMS = { add: (a, b) => a + b, half: (a) => Math.floor(Number(a) / 2), a: function (a, b) { return [b, a] } }
const CHECKS = [
  { name: 'small', ok: (n) => Math.abs(Number(n)) < 3, about: { max: 3 } },
  { name: 'whole', ok: (n) => { const k = Number(n); return Number.isInteger(k) }, about: undefined },
]
class AppError extends Error {
  readonly code: string = 'app'
  constructor(message: string, readonly extra?: unknown) { super(\`app: \${message}\`); this.name = 'AppError' }
}
class Missing extends AppError {
  constructor(readonly id, more = 2) { super(String(id), [id, more]); this.name = 'Missing' }
}
const grouped = { failing: (d) => failing(d), first: firstOf, by: { which: whichOf, max: 3 } }
function firstOf(xs) { return xs[0] }
function whichOf(xs, n = 1) { return [xs.length, n] }
class Quiet extends Error { override name = 'Quiet' }
class Bare extends Error {}
class Later extends Missing {}
const failing = (d) => {
  const n = ((Math.trunc(Number(d.i)) || 0) % 8 + 8) % 8
  if (n === 0) throw new Missing(d.s)
  if (n === 1) throw new AppError('one')
  if (n === 2) throw new Quiet(d.s)
  if (n === 3) throw new Bare()
  if (n === 4) throw new RangeError('four')
  if (n === 5) throw new Later(d.n, 9)
  if (n === 6) throw new Error('six')
  return n
}
const which = (e: unknown) => [
  e instanceof Error, e instanceof AppError, e instanceof Missing, e instanceof Quiet, e instanceof Bare,
  e instanceof Later, e instanceof RangeError, e instanceof TypeError,
]
interface Row { id: number; name: string; tags: string[] }
class Repo {
  private readonly limit = ROWS.length
  readonly names: string[]
  constructor(private readonly rows: Row[], readonly label = 'all', n = 1) {
    const long = \`\${label}!\`
    this.names = [long, ...rows.map((row) => row.name)].slice(0, this.limit + n)
  }
  static of(...names: string[]) { return names.length }
  get size() { return this.rows.length }
  get wide() { return this.size > this.limit }
  find(id, or = 0) { return this.rows.find((row) => row.id === id) ?? or }
  has(id) { return this.find(id) !== 0 && !this.wide }
  each(...ids) { return ids.map((id) => this.has(id)) }
  async slow(n) { return n <= 0 ? this.label : \`\${await this.slow(n - 1)}.\` }
}
class Users {
  at = 1
  constructor(readonly repo: Repo, private readonly more?: Repo) {}
  names() { return [this.at, this.repo.names, this.more?.names, this.repo.size, this.repo.find(this.at)] }
  async deep(n) { return [await this.repo.slow(n), this.repo.each(1, n, 9)] }
}
const REPO = new Repo(ROWS)
const about = (repo: Repo, n) => [repo.size, repo.wide, repo.label, repo.names, repo.has(n), repo.each(n, 1)]
const first = ([a, b], ...[c, d = 'none']) => [a, b, c, d]
`

const DATES = [
  '0',
  '-1',
  '1.9',
  '0 / 0',
  '8.64e15',
  '8.64e15 + 1',
  'START',
  'START + d.i * 864e5',
  'Date.UTC(2024, 1, 29)',
]
const PARTS = 'FullYear Month Date Day Hours Minutes Seconds Milliseconds'.split(' ')
const SETS = [
  'Time(d.n)',
  'UTCFullYear(50)',
  'UTCFullYear(2024, 1, 29)',
  'UTCMonth(-1)',
  'UTCMonth(13, 31)',
  'UTCDate(0)',
  'UTCDate(d.i * 1.9)',
  'UTCHours(0, 0, 0, 0)',
  'UTCHours(25, -1)',
  'UTCMinutes(61, 1.9, NaN)',
  'UTCSeconds(-1, 1001)',
  'UTCMilliseconds(1e9)',
  'UTCDate(1e17)',
]
const UTC = [
  '2026',
  '2026, 0',
  '2026, 13, 40, 25, 61, 61, 1001',
  '99, 0',
  '-1, 0, 1',
  '2026, 0, 0',
  'NaN, 1',
  'd.i, d.n, d.i',
  "'2026', '1'",
  '275760, 8, 13',
  '275760, 8, 14',
  '1e300, 0',
  '2026, 0, 1, 0, 0, 0, 0.9',
]

const attempt = (value: string): string =>
  `(() => { try { return ${value} } catch (e) { return e.name } })()`

export const FORMS: readonly string[] = [
  'const all = d.xs.map((x, i) => ({ x: Number(x), i })); return [all.toSorted((a, b) => (a.i % 3 - b.i % 3) * d.n), all.toSorted((a, b) => (d.i > 1 ? b.i - a.i : a.i - b.i)), [...all].sort((a, b) => (a.i - b.i) * (d.n ? -1 : 1))]',
  'const by = d.i > 1 ? "name" : "id"; const all = [...ROWS, ...ROWS, { id: 0, name: d.s, tags: [] }]; const same = [...all]; same.sort((a, b) => (a[by] < b[by] ? -1 : a[by] > b[by] ? 1 : 0) * d.i); return [same, all.toSorted((a, b) => (a[by] < b[by] ? -1 : a[by] > b[by] ? 1 : 0) * d.i || b.id - a.id)]',
  'const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0); const byId = (a, b) => b.id - a.id; const all = [...ROWS, ...ROWS, { id: 0, name: d.s, tags: [] }]; const ways = { name: byName, id: byId }; const by = d.i > 1 ? "name" : "id"; const own = [...all]; own.sort(ways[by]); return [own, all.toSorted(byName), [...all].sort(d.n ? byId : byName)]',
  'const down = d.n > 0; const ways = { up: (a, b) => a - b, down: (a, b) => (down ? b - a : a - b) }; const by = String(d.s); const xs = d.xs.map(Number).filter((x) => !Number.isNaN(x)); return [xs.toSorted(ways[by]), [...xs].sort(ways[by] ?? ways.down)]',
  'const ways = { a: (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0), b: (a, b) => a.id - b.id }; const by = d.i > 1 ? "a" : d.i < 0 ? "b" : "c"; const way = ways[by]; if (!way) return "none"; return [...ROWS, { id: 0, name: d.s, tags: [] }].sort(way)',
  'const out = []; for (const n of [1, d.i, d.n]) { n > 1 ? out.push(n) : n < 0 ? out.push("less") : null; n && out.push(String(n)); n || out.push("none") } d.s ?? out.push("no text"); return out',
  'let n = 0; const seen = new Set(); d.xs.forEach((x) => (x ? seen.add(String(x)) : (n += 1))); d.b && n++; return [n, [...seen]]',
  'const by = String(d.s); try { return SUMS[by](d.n, d.i) } catch (e) { return e instanceof TypeError }',
  'const by = d.i > 1 ? "add" : "half"; const fromSums = SUMS[by]; return [fromSums(d.n, d.i), SUMS[by](d.i, 1), SUMS.a(1, 2), (SUMS[String(d.s)] ?? SUMS.half)(d.i, 2)]',
  'const base = d.i; const own = { up: (n) => n + base, down(n) { const k = n - base; return k * 2 } }; const by = d.n > 0 ? "up" : "down"; return [1, 2].map(own[by])',
  'const by = String(d.s); const fromSums = SUMS[by]; if (!fromSums) return ["none", d.s in SUMS, Object.keys(SUMS)]; return fromSums(d.n, d.i)',
  'let all = d.i; for (const by of ["add", "half", "add"]) all = SUMS[by](all, 3); return all',
  'return [CHECKS.filter((one) => !one.ok(d.n)).map((one) => one.name), CHECKS.every(({ ok }) => ok(d.i)), CHECKS.length]',
  'const broken = CHECKS.find((one) => !one.ok(d.n)); return broken ? { failed: broken.name, max: broken.about?.max ?? null } : "fine"',
  'const steps = [(n) => n + 1, (n) => n * 2, (n) => { let k = n; for (let i = 0; i < 2; i++) k += i; return k }]; let n = d.i; for (const step of steps) n = step(n); return [n, steps.reduce((at, step) => step(at), d.i), steps.map((step, i) => [i, step(1)]), steps.slice(1).some((step) => step(d.i) > 3)]',
  'const seen = []; const tell = [(n) => { seen.push(["a", n]) }, (n) => { seen.push(["b", n]) }]; for (const n of [1, d.i]) tell.forEach((one) => { one(n) }); return seen',
  'const asked = { down: d.i > 2, way: -d.i }; return ROWS.concat(ROWS).toSorted((a, b) => (asked.down ? (a.name < b.name ? 1 : a.name > b.name ? -1 : 0) : a.id - b.id) || asked.way * (a.id - b.id))',
  'return [ops.find(d.n), ops.find(2), ops.all(), ops.limit, ops.names.long, ops.names.deep.zero]',
  'return [ops.label(1), ops.label(d.n), ops.label(d.s, d.s), ops.names.of(d.i), ops.names.deep.twice(d.i)]',
  'return [await ops.later(d.i), await ops.sum(), await ops.sum(1, d.i, 3), await ops.steps(4)]',
  'return [ops.down(4), [1, 2].map(ops.names.of), d.xs.map(ops.names.of), [3, 0].map(ops.names.deep.twice)]',
  'return [about(REPO, d.n), about(new Repo(ROWS.slice(1), d.s, 0), 2), REPO.find(d.i), REPO.find(9, d.s)]',
  'const own = new Repo([...ROWS, ...ROWS]); const users = new Users(own); return [users.names(), users.at, users.repo.label, own.wide]',
  'const users = new Users(REPO); return [await users.deep(2), await users.deep(d.i % 5), await REPO.slow(1)]',
  'return [Repo.of(), Repo.of(d.s, d.t), new Repo([]).size, new Users(REPO, new Repo([], d.s)).repo.has(1)]',
  'return [grouped.first(d.xs), grouped.by.which(d.xs), grouped.by.max, [d.xs, [1]].map(grouped.first)]',
  'try { return failing(d) } catch (e) { return [which(e), e.name, e.message, String(e), { ...e }, Object.keys(e), JSON.stringify(e), e.id, e.code, e.extra] }',
  'try { try { return failing(d) } catch (e) { if (e instanceof AppError) throw e; throw new Missing(e.message) } } catch (e) { return [which(e), `${e}`, e.extra] } finally { d = null }',
  'const e = new Missing(d.s); const same = e; try { throw same } catch (x) { return [x === e, which(e), which(d.t), which(null), e.id, e] }',
  'try { return ops.fail(d.i) } catch (e) { return e.message }',
  'return [Level.Low, Level.High, Level.Top, Level[5], Level[Level.Low], Level.Name, Object.keys(Level), Object.values(Level)]',
  'return [Right.Read, Right.Write, Right.All, Right.Less, Right[2], Right]',
  "const level = d.yes ? Level.High : Level.Low; switch (level) { case Level.High: return 'high'; default: return Level[level] }",
  'return [count(), count(d.s), count(d.s, d.n), count(1, ...d.xs, 2)]',
  "return [cx(), cx('a', d.yes && 'b', d.s, null), cx(...d.xs, ...d.ys)]",
  'const own = (a, ...xs) => [a, xs]; return [own(), own(1), own(1, 2, 3), own(d.s, ...d.xs)]',
  'return [first([1, 2]), first([1], 3), first(d.xs, d.s, d.n, 9)]',
  'return [sql`select ${d.s}`, sql`${d.n} and ${d.xs}`, sql``, sql`a\\nb\\u{1F600}`]',
  ...DATES.map(
    (time) =>
      `const date = new Date(${time}); return [date.getTime(), ${PARTS.map((part) => `date.getUTC${part}()`).join(', ')}, ${attempt('date.toISOString()')}, +date, date - 1, date > START, date <= 0]`,
  ),
  "const a = new Date('2026-01-02T03:04:05.678+05:30'); const b = new Date(a); const c = new Date('2026-13-01'); return [a.toISOString(), b - a, a < b, b >= a, c.getTime(), new Date(a.getTime() + 1).toISOString()]",
  'const from = new Date(START); const to = new Date(START + 36e5 * 49); return Math.floor((to - from) / 864e5)',
  ...UTC.map((parts) => `return Date.UTC(${parts})`),
  ...DATES.flatMap((time) =>
    SETS.map((set) => `const date = new Date(${time}); date.set${set}; return date.getTime()`),
  ),
  'const day = new Date(START); day.setUTCHours(0, 0, 0, 0); const all = []; for (let i = 0; i < 40; i++) { all.push(day.toISOString().slice(0, 10)); day.setUTCDate(day.getUTCDate() + d.i) } return all',
  'const end = new Date(START); const from = new Date(end); end.setUTCMonth(end.getUTCMonth() + 1, 0); return [end - from, from.toISOString(), end.getUTCDate()]',
  'const at = new Date(); const now = Date.now(); return [now - at.getTime() < 1000, at.getUTCFullYear() > 2025, at.toISOString().length]',
  ...['16', '2', '36', '10', 'undefined', '1', '37', 'NaN', "'16'", '2.9'].map(
    (radix) =>
      `return [d.n, d.i, 255, -0.5, 1e21, 0.1, NaN, -0, d.s, d.yes].map((x) => { try { return x.toString(${radix}) } catch (e) { return e.name } })`,
  ),
  ...['0', '-1', 'd.i', 'NaN', '99', '1.5'].map(
    (at) => `return [${attempt(`d.xs.with(${at}, d.s)`)}, d.xs]`,
  ),
  "return ['hex', 'base64', 'base64url'].length + createHash('sha256').update(d.s).digest('hex')",
  "return [createHash('sha512').update(d.s).update('é😀').digest('base64'), createHash('sha256').update('', 'utf8').digest('base64url')]",
  "return [createHmac('sha256', 'key').update(d.s).digest('hex'), createHmac('sha512', d.s + 'x').update('a').update('b').digest('base64url')]",
  "return [process.env.FYRQO_NO_SUCH_NAME, process.env.FYRQO_NO_SUCH_NAME ?? 'none', Number.parseInt(process.env.FYRQO_NO_SUCH_NAME ?? '3', 10)]",
]
