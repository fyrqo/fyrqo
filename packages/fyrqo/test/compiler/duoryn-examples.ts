/** Functions as an app writes them, which all have a form in Duoryn. */
export const EXAMPLES = `enum Size { Small, Large = 5, Huge }
enum Tone { Soft = 'soft', Loud = 'loud' }
enum Right { Read = 1 << 0, Write = 1 << 1, All = Read | Write }
export function enums(ns: number[], text: string): string {
  const size: Size = ns.length > 2 ? Size.Huge : Size.Small
  const tone = Object.values(Tone).find((one) => one === text) ?? Tone.Loud
  return JSON.stringify([size, tone, tone === Tone.Loud, Size, Tone, Object.keys(Size), Right, Right.All & ns.length, { 0: 'a', 7: text, b: size }])
}
interface Fruit { name: string; kind: string; n: number }
const joined = (a: string, b: string) => a + b
export function backwards(ns: number[], text: string): string {
  let [a, b] = [ns[0] ?? 0, ns.length]
  ;[a, b] = [b, a]
  const row = [...ns, 7, 8]
  ;[row[0], row[1]] = [row[1] ?? 0, row[0] ?? 0]
  const last = ns.findLast((n) => n > 1)
  const all = Object.assign({}, { a, text }, { text: joined(text, '!') })
  const more = Object.assign({ a: 1, b: 'x' }, { b: text })
  return JSON.stringify([a, b, row, last ?? null, ns.reduceRight((t, n) => t + n + ',', ''), all, more])
}
export function sortedBy(all: Fruit[], key: 'name' | 'kind', asked: number) {
  const way = asked === 3 ? Number.NaN : asked
  const list = (rows: Fruit[]): string => rows.map((row) => [row.name, row.n, row[key]].join('/')).join()
  const own = [...all]
  own.sort((a, b) => (a.n - b.n) * way)
  return [
    list(own),
    list(all.toSorted((a, b) => (a[key] < b[key] ? -1 : 1) * (way < 0 ? -1 : 1))),
    list([...all].sort((a, b) => way * (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0) || b.n - a.n)),
    list(all.toSorted((a, b) => (key === 'name' ? a.n - b.n : b.n - a.n))),
  ]
}
export function sortedWays(all: Fruit[]) {
  const names = (rows: Fruit[]): string => rows.map((row) => row.name + row.kind + row.n).join()
  return [
    names([...all].sort((a, b) => (a.name < b.name ? -1 : 1))),
    names([...all].sort((a, b) => (a.name > b.name ? 1 : -1))),
    names([...all].sort((a, b) => (b.name > a.name ? 1 : -1))),
    names([...all].sort((a, b) => (a.name === b.name ? 0 : a.name > b.name ? -1 : 1))),
    names(all.toSorted((a, b) => { if (a.kind < b.kind) return -1; if (a.kind > b.kind) return 1; return b.n - a.n })),
    Object.entries({ x: 3, y: 1, z: 2 }).sort(([, a], [, b]) => b - a).map(([key]) => key).join(),
    names([...all].sort(({ n: a }, { n: b }) => a - b)),
    names(all.toSorted((a, b) => a.n - b.n || (a.kind < b.kind ? 1 : -1))),
  ]
}
export function closes(n: number): string {
  let steps = ''
  const __n = n
  try { steps += 'a'; if (n > 1) throw new Error('big'); steps += 'b' } catch { steps += 'c' } finally { steps += 'd' }
  for (const m of [1, 2, 3]) { try { for (const k of [1, 2]) { if (k === m) break; steps += k } } finally { steps += __n } }
  try { try { if (n < 0) throw new Error('low') } finally { steps += 'e' } } catch (e) { steps += e instanceof Error ? e.message : '' }
  return steps
}
export function queued(ns: number[]) {
  const list = [...ns]
  const last = list.pop()
  const first = list.shift()
  const cut = [1, 2, 3, 4]
  cut.splice(1, 2, ...ns)
  const tail = [...ns]
  tail.splice(-2, 1)
  return { list, first: first ?? null, last: last ?? null, cut, tail }
}
export function taken(all: Fruit[]) {
  const seen: number[] = []
  const isDone = all.some((row) => {
    if (row.n < 0) return true
    seen.push(row.n)
    return false
  })
  const size = seen.push(7, 8)
  const cut = seen.splice(1, 2)
  const [last] = seen.splice(-1)
  return { isDone, seen, size, cut, last: last ?? null }
}
export function gathered(all: Fruit[]) {
  const sums = all.reduce<Record<string, number>>((into, row) => {
    if (row.n < 0) return into
    into[row.kind] = (into[row.kind] ?? 0) + row.n
    return into
  }, {})
  let keys = ''
  for (const key in sums) keys += key
  return { sums, keys, zeros: new Array<number>(2).fill(0), some: { a: 1, ...(all.length > 1 && { b: keys }) } }
}
export function grown(ns: number[]): { all: number[][]; row: number[]; copy: number[]; text: string } {
  const all: number[][] = []
  const row = [0]
  for (const n of ns) {
    const own: number[] = []
    if (n > 1) own.push(n, own.length)
    own.unshift(...ns.slice(0, 1), -n)
    all.push(own)
    row.push(n * row.length)
    row.push(...row.filter((x) => x > 100))
  }
  let copy = row.map((x) => x + 1)
  copy.push(all.length)
  if (copy.length > 5) { all.push(row); return { all, row, copy, text: 'long' } }
  ns.forEach((n, i) => copy.push(n + i))
  return { all, row, copy, text: \`\${row.length} \${copy.join('-')}\` }
}
const PAGES = [['/ico', 'ICO', 'coins'], ['/swap', 'Swap', 'arrows']] as const
const KINDS = ['x', 'instagram'] as const
type Pair = [string, string]
const pairOf = (a: string): Pair => [a, a.toUpperCase()]
export function tuples(at: number, name: string) {
  const points: [number, number][] = [[1, 2], [3, 4.5]]
  const [first, ...others] = KINDS
  const [, [url, label]] = PAGES
  const pair = pairOf(name)
  const [low, high] = pair
  const some: readonly [string, ...string[]] = [name, ...KINDS]
  return {
    links: PAGES.map(([to, text, icon], i) => \`\${i}\${to}\${text}\${icon}\`),
    icon: PAGES[1][2].length,
    any: PAGES.find(([to]) => to === name)?.[1] ?? null,
    is: KINDS.some((kind) => kind === name),
    sum: points.reduce((n, [x, y]) => n + x * y, 0),
    point: points[at]?.[1] ?? -1,
    first, others, url, label, low, high, pair, some, rest: some.slice(1), count: some[0].length + pair.length,
  }
}
const LINKS = [
  { name: 'X', icon: 'x', href: '/x', label: 'On X' },
  { name: 'Mail', icon: 'm', href: null },
  { name: 'Feed', icon: 'f', href: '/feed', more: { all: true } },
]
type Shape = { kind: 'round'; radius: number } | { kind: 'box'; width: number; height: number; note?: string }
const shape = (n: number): Shape =>
  n < 1 ? { kind: 'round', radius: 2 } : n < 2 ? { kind: 'box', width: 2, height: n } : { kind: 'box', width: 2, height: n, note: 'big' }
const area = (of: Shape) => (of.kind === 'round' ? of.radius * of.radius * 3 : of.width * of.height)
export function shapes(n: number, name: string) {
  const own = [{ id: 1, name }, { id: 2 }, { id: 3, name, last: n }].length
  const all = [shape(0), shape(n), shape(3)]
  const picked = n > 1 ? { n } : { n, name }
  return {
    own, all, picked, one: shape(n),
    links: LINKS,
    labels: LINKS.map(({ label, name: called, href }) => label ?? \`\${called} \${href}\`),
    more: LINKS.filter((l) => l.more?.all).length,
    areas: all.map((s) => area(s)),
    notes: all.map((s) => (s.kind === 'box' ? (s.note ?? 'none') : 'round')),
  }
}
export function newest(ns: number[]) {
  const rows: { at: number; name: string }[] = []
  for (const n of ns) rows.push({ at: n, name: \`n\${rows.length}\` })
  if (rows.length > 3) return rows.sort((a, b) => b.at - a.at).slice(0, 2)
  return rows.reverse()
}
export function ordered(ns: number[]) {
  const all = ns.map((n) => n * 2)
  const first = all[0] ?? null
  all.reverse()
  const before = all.join()
  all.sort((a, b) => a - b)
  if (all.length > 2) all.push(1)
  return { first, before, all, last: all[all.length - 1] ?? null, sorted: middle(all) }
}
function middle(ns: number[]): number {
  const own = [...ns]
  return own.sort((a, b) => a - b)[Math.floor(own.length / 2)] ?? -1
}
export function grownTry(n: number): string[] {
  const seen: string[] = []
  try {
    for (let i = 0; i < 9; i++) { seen.push(\`\${i}\`); if (i >= n) throw new Error('full') }
  } catch { seen.push('caught') }
  switch (n) { case 1: seen.push('one'); break; default: seen.unshift('other') }
  return seen.length > 3 ? seen : [...seen, 'end']
}
import { error, notFound } from 'fyrqo/server'
export interface Line { name: string; cents: number; quantity: number; note?: string }
export interface Order { lines: Line[]; coupon: string | null }
const VAT = 0.19 * 2
const NAMES = ['a', 'b', 'c']
export const plus = (a: number, b: number) => a + b
export function total(order: Order): number {
  let sum = 0
  for (const line of order.lines) sum += line.cents * line.quantity
  if (order.coupon === 'HALF') sum = Math.round(sum / 2)
  return sum
}
export function label(line: Line): string {
  const note = line.note ? \` (\${line.note.trim()})\` : ''
  return \`\${line.quantity} x \${line.name}\${note}: \${(line.cents / 100).toFixed(2)}\`
}
export function cheapest(lines: Line[]): Line | undefined {
  return lines.reduce<Line | undefined>((best, line) => (best && best.cents <= line.cents ? best : line), undefined)
}
export function find(lines: Line[], name: string): Line {
  if (!name) throw new Error('No name')
  const found = lines.find((l) => l.name === name)
  if (!found) throw notFound(\`No \${name}\`)
  return found
}
export const checked = (lines: Line[], name: string) => find(lines, name).cents + VAT
export const names = (lines: Line[]) => lines.filter((l, i) => i > 0 && l.quantity > 0).map((l) => l.name).join(', ')
export function kind(n: number): 'none' | 'one' | 'many' {
  switch (n) {
    case 0: return 'none'
    case 1: case -1: return 'one'
    default: return 'many'
  }
}
export function first(xs: string[]): string { const [a = 'nothing', , c] = xs; return a + (c ?? '-') }
export function withNote(line: Line, note: string): Line { return { ...line, note } }
export const known = (n: string) => NAMES.includes(n)
export function guarded(xs: number[]): number[] { return xs.map((x) => { if (x < 0) throw error(400, 'negative'); const y = x * 2; if (y > 10) return 10; return y }) }
export const dflt = (n = 3) => n + 1
export const orders = (a: number) => ({ b: a, a })
export interface Node { value: number; kids: Node[]; next?: Node }
export const sum = (n: Node): number => n.value + n.kids.reduce((a, k) => a + sum(k), 0) + (n.next ? sum(n.next) : 0)
export const fact = (n: number): number => (n <= 1 ? 1 : n * fact(n - 1))
export function capture(xs: string[]): string { let best: string | null = null; const n = xs.map((x) => { best = x; return x !== '' ? 1 : 0 }); return best === null ? 'none' : 'some' }
export function shadow(x: number): number { const y = x; { const x = y * 2; if (x > 3) { const y = 1; return x + y } } return x + y }
export function order(xs: number[]): string { let t = 0; const a = [t, ...xs.map((x) => { t += x; return t }), t]; return a.join(' ') }
export function lateLet(n: number): string { let s: string; if (n > 1) s = 'a'; else s = 'b'; return s }
export function nothing(n: number): void { if (n > 1) throw error(400, 'big') }
export function uses(n: number): number { nothing(n); return n }
export function late(a: boolean, xs: string[]): string { return a && xs.length ? xs.join('') : (xs[0] || 'x') }
export function mid(n: number): string { switch (n) { default: return 'd'; case 1: return 'one'; case 2: case 3: { const t = 'few'; return t } } }
export function pick(k: 'a' | 'b'): { k: 'a' | 'b'; n: number } { return { k, n: k === 'a' ? 1 : 2 } }
export function destr({ value, kids: [first] }: Node): number { return value + (first?.value ?? 0) }
export function chain(n: Node | null): string { return n?.next?.kids[0]?.value.toFixed(1) ?? 'no' }
export function never(): never { throw new Error('x') }
export function callsNever(n: number): number { if (n > 1) return never(); return n }
export function tern(n: number) { const o = n > 1 ? { a: 1, b: 'x' } : { a: 2, b: 'y' }; return o.a + o.b }
export function nested(xs: number[][]): number[] { return xs.flatMap((x) => x.filter((y) => y > 0)) }
export function reserved(match: number, fn: number, record: string): string { const type = match + fn; return record + type }
export function unusedThrow(n: number): number { const xs = [1, 2].map((x) => { if (x > n) throw new Error('gt ' + x); return x }); return xs.length }
export function onlyThrows(xs: number[]): number[] { return xs.map((x) => { throw new Error('no') }) }
export function guard(xs: string[]): string { const [a] = xs; if (!a) return ''; return a.trim() }
export function when(d: boolean | undefined) { if (d === undefined) return null; return d ? 1 : 0 }
export function add(a: number | null, b: number) { let t: number | null = a; t ??= 5; t += b; return t }
export function nul(x: string | null) { return x && x.trim() }
export function comma(): string { return ['a', 'b'].map((x, i) => \`\${i}\${x}\`).join() }
export const gone = (n: number): undefined => { nothing(n); return undefined }
export function passes(n: number): string | undefined { return gone(n) }
export function either(n: number): string { return gone(n) ?? 'or' }
export function other(n: number): string { return \`\${gone(n)}\` }
export function same(n: number): boolean { return gone(n) === null }
export function inList(n: number): (string | undefined)[] { return [gone(n), 'a'] }
export function tested(n: number): number { if (gone(n)) return 1; return 2 }
export function reasoned(n: number): number { throw new Error(gone(n)) }
export function unusedMap(n: number, xs: number[]): number { const _ = xs.map((x) => { nothing(x); return x }); return n }
export function short(n: number, xs: string[]): string[] { return n > 1 ? xs.map(() => { throw new Error('in') }) : xs }
export function listLength(xs: string[]): number { return xs.map((): string => { throw new Error('len') }).length }
export function bothWays(n: number, xs: number[]): number[] { return xs.map((x) => { if (x > n) throw new Error('a'); else { throw new Error('b') } }) }
export function viaNever(n: number, xs: number[]): number[] { return xs.map((x) => { if (x > n) return never(); throw new Error('b' + x) }) }
export function deepThrows(n: number, xs: number[]): number[] { return xs.map((x) => { if (x > n) { if (x > 5) throw new Error('a'); else throw new Error('b') } else { return x } }) }
export function alike($n: number, _dn: number, _0dn: number): number[] { const $d = $n - _dn; const _dd = _dn - _0dn; return [$d, _dd] }
export interface P { x: number; y?: number }
export function loopReassign(xs: number[]): string { let l = xs; let n = 0; for (const x of l) { l = [...l, x]; n += 1 } return \`\${n} \${l.length}\` }
export function closureLater(xs: number[]): number { let k = 1; const ys = xs.map((x) => { k = k + x; return k }); return ys.reduce((a, b) => a * 2 + b, k) }
export function narrowLost(xs: number[]): number { let v: number | null = 5; if (v !== null) { const ys = xs.map((x) => { v = null; return x }); return (v ?? 0) + ys.length } return -1 }
export function spreadOpt(p: P): P { return { ...p, y: 3 } }
export function eqMaybe(a: number | null, b: number | null): boolean { return a === b }
export function eqLoose(a: number | null, b?: number): boolean { return a == b }
export function andChain(a: string | null, b: number): string | null { return b > 1 && a !== null && a !== '' ? a : null }
export function zero(n: number): string { return n && 'x' ? 'y' : 'n' }
export function orNum(n?: number): number { return n || 7 }
export function andNum(n: number): number { return n && n + 1 }
export function strNum(a: string, n: number): string { return a + n + 1 + (n + 1) + -n + true + null + undefined }
export function numFirst(a: string, n: number): string { return n + 1 + a }
export function innerShadow(xs: number[], ys: number[]): number[] { return xs.map((x) => ys.map((x) => x * 2).reduce((x, y) => x + y, x)) }
export function defaultNull(o: { a?: number; b: number | null }): string { const { a = 4, b = 9 } = o; return \`\${a} \${b}\` }
export function plusPlus(n: number): number { let i = n; i++; i--; i++; i *= 3; i /= 2; i -= 1; return i }
export function orAssign(a: string, b: number | null): string { let s = a; s ||= 'z'; let m = b; m &&= m + 1; m ??= 8; return s + m }
export function caseStr(s: string): number { switch (s.trim()) { case 'a': case 'b': return 1; case '': break; default: return 3 } return 2 }
export function caseThrow(n: number): string { switch (true) { case n > 5: return 'big'; case n > 2: return 'mid'; default: return 'small' } }
export function sparse(xs: (number | null)[]): number { return xs.filter((x) => x !== null).length + xs.map((x) => x ?? 1).reduce((a, b) => a + b, 0) }
export function longText(n: number): string { let s = ''; for (const c of 'abc') { s += c.repeat(2) + n } return s }
export function quoted() { return { 'a-b': 1, 'ü': 2 } }
export function counted(xs: number[]): string { let last: number | null = null; const n = xs.map((x) => { last = x; return x }).length; return \`\${last ?? 'none'} \${n}\` }
interface Thing { id: number; name: string; note?: string; tags: string[]; ok: boolean }
const PRICES = Object.freeze({ small: 3, big: 9.5 })
const MIXED = { a: 'x', c: [1, NaN], d: { e: true } }
const above = (n: number): number => { if (n < 0) throw new Error(\`below \${n}\`); if (n > 90) throw notFound(); return n }
export function steps(n: number): number { let i = 0; let sum = 0; while (true) { i++; if (i > n) break; if (i === 3) continue; sum += i } return sum }
export function primes(up: number): number { let count = 0; for (let n = 2; n <= up; n++) { let is = true; for (let i = 2; i * i <= n; i++) { if (n % i === 0) { is = false; break } } if (is) count++ } return count }
export function pairs(xs: number[]): string { let t = ''; for (let i = 0, j = xs.length - 1; i < j; i++, j--) { if (xs[i] === xs[j]) continue; t += \`\${i}\${j} \` } return t }
export function tried(xs: number[]): string { let t = ''; for (let i = 0; ; i++) { try { if (i === xs.length) break; if (xs[i] === 1) continue; t += above(xs[i] ?? 0) } catch { t += '!' } t += ',' } return t }
export function halves(all: number): number { let n = all; let k = 0; do { k++; if (k === 2) continue; n = n / 2 } while (n > 1); return k }
export function square(n: number): number { let i = 0; while (true) { i++; if (i * i > n) return i } }
export function passing(xs: number[]): number[] { let out: number[] = []; let i = 0; while (i < xs.length) { const x = xs[i] ?? 0; i++; switch (x) { case 1: continue; case 2: break; default: out = [...out, x] } if (x === 7) break } return out }
export function kinds(xs: number[]): string[] { return xs.map((x) => { switch (x) { case 1: return 'one'; case 2: case 3: { const t = 'few'; return t + x } case 5: break; default: if (x > 50) return 'many' } const t = x * 2; if (t > 20) { if (t > 40) return 'big' } return \`r\${t}\` }) }
export function sizes(xs: Thing[]): (number | null)[] { return xs.map(({ name, ok }) => { switch (name.length) { default: return ok ? 1 : null; case 0: return 0; case 1: { switch (ok) { case true: return 10 } return 11 } } }) }
export function waves(x: number): string[] { const xs = [x, 3, -4]; return [Math.hypot(...xs), Math.hypot(x, 4), Math.hypot(), Math.sin(x), Math.cos(x), Math.tan(x), Math.atan(x), Math.atan2(x, -2), Math.asin(x / 9), Math.acos(x / 9), Math.exp(x), Math.log(x), Math.log2(x), Math.log10(x)].map((n) => n.toFixed(9)) }
export function dust(count: number): string[] {
  let seed = 8572
  function rand() { return (seed = (seed * 16807) % 2147483647) / 2147483647 }
  const out = ['', '', '']
  for (let n = 0; n < count; n++) { const a = rand() * 6, r = rand() * rand(); out[n % 3] += 'M' + Math.round(a) + ' ' + Math.round(r * 9) }
  return out
}
export function plainError(n: number): string {
  try { if (n > 1) throw Error('large'); throw Error(String(n)) } catch (e) { return e instanceof Error ? e.message : 'none' }
}
export function based(x: number, t: string, by: number): (string | null)[] {
  const from = [parseInt(t, 16), Number.parseInt(t, 2), parseInt(t, by), parseInt(t.slice(0, 2), 36)]
  return [...from.map((n) => String(n)), x.toString(16), x.toString(by), x.toString(10), (-x).toString(2)]
}
export function untilLarge(xs: number[]): number[] {
  let i = 0
  const next = (): number | null => (i < xs.length ? (xs[i++] ?? null) : null)
  const out: number[] = []
  let x: number | null
  while ((x = next()) !== null && x < 50) out.push(x)
  return out
}
export function setsInside(a: string | null, n: number): string {
  let id = n
  let t: string | null = a
  let k = 0
  const first = id++
  const second = ++id
  const text = (t ??= 'none') + '!'
  const twice = [(k += 2), n]
  const minus = -(k = n)
  let on = n > 1
  const and = (on &&= n > 2) ? 'big' : 'small'
  let c = 0, d = 0
  c = d = n + 1
  return \`\${first} \${second} \${id--} \${text} \${twice.join()} \${minus} \${and} \${k} \${c} \${d} \${t}\`
}
export function writtenInPlace(xs: number[], n: number): string {
  let out = ''
  let count = 0
  const add = (t: string, times = 1) => { if (t === '') return; out += t.repeat(times); count++ }
  function label(x: number) { if (x > 2) return 'big'; return x > 1 ? 'mid' : 'small' }
  for (const x of xs) add(label(x), x > 3 ? 2 : 1)
  add('')
  add('end')
  return out + count + label(n)
}
export function turns(xs: number[]): string { let t = ''; xs.forEach((x, i) => { if (x < 0) return; if (x === 5) { t += 'five'; return } t += \`\${i}:\${x},\` }); return t }
export function lastOk(xs: Thing[]): string | null { let last: string | null = null; xs.forEach((x) => { if (x.ok) last = x.name }); return last }
export function added(xs: number[]): number { let n = 0; xs.forEach((x) => { n += above(x) }); return n }
export function byParts(xs: Thing[]): Thing[] { return [...xs].sort((a, b) => a.name.split('a').length - b.name.split('a').length || b.id - a.id) }
export function down(xs: number[]): number[] { return xs.map((x) => x).sort((x, y) => { return y - x }) }
export function message(n: number): string { try { return String(above(n)) } catch (e) { return e instanceof Error ? e.message : String(e) } }
export function attempts(xs: number[]): string { let t = ''; for (const x of xs) { try { if (x === 1) continue; if (x === 2) break; for (const y of xs) { if (y === 77) throw error(418, \`tea \${x}\`); if (y > 60) break } t += above(x); if (x === 3) return \`\${t}!\` } catch (e) { t += \`[\${(e as Error).message}]\`; if (t !== '' && x === 91) throw e } } return t }
export function nestedTry(xs: number[]): number { let n = 0; try { n = xs.map((x) => above(x) + 1).reduce((a, b) => a + b, 0); n = xs.filter((x) => above(x) > 2).length + n } catch { n = n - 1 } return n }
export function tryInTry(n: number): number { try { try { if (n > 2) throw new Error('in'); return above(n) } catch (e) { if (n > 5) throw e; return above(-n) } } catch { return -99 } }
export function tryOver(xs: number[]): number { let n = 0; for (const x of xs) { try { for (const y of xs.map((z) => above(z - x))) n += y; n += xs.flatMap((z) => (z > 9 ? [above(x), z] : [])).length } catch { n += 0.5 } } return n }
const waits = async (n: number): Promise<number> => above(n) + 1
const done = async (xs: number[], n: number): Promise<void> => { if (xs.includes(n)) throw error(409, 'done') }
export async function awaited(n: number): Promise<number> { const a = await waits(n); return a * (await waits(a)) }
export const awaitGives = async (n: number) => waits(n)
export async function awaitLoop(xs: number[]) { let n = 0; for (const x of xs) { if ((await waits(x)) > 50) break; n += await waits(x) } while ((await waits(n)) > 9) n -= 7; return { n, all: [await waits(1), n] } }
export async function awaitTry(xs: number[], n: number): Promise<string> { try { await done(xs, n); return \`ok \${await waits(n)}\` } catch (e) { return (e as Error).message } }
export async function awaitEither(n: number) { return n > 5 ? await waits(-n) : (await waits(n)) || (await waits(n + 1)) }
export async function awaitValue(n: number): Promise<number | null> { const m = await n; await done([], m); return m > 1 ? m : null }
export function tryWhile(n: number): number { let i = n; try { while (above(i) > 0) { i = i - 7 } } catch (e) { return i } return 1000 }
export function jsonOf(n: number, t: string, xs: (number | null)[], f: boolean): string { return JSON.stringify({ n, t, xs, f, 'a "b"': [t, 'é🎉\\n'], deep: { t: [{ n }] } }) }
export function jsonText(t: string): string { return JSON.stringify(t) + JSON.stringify(MIXED) }
export function jsonList(xs: Thing[]): string { const all = xs.map((x) => ({ id: x.id, note: x.note })); return JSON.stringify(all) }
export function fieldLists(): string { return \`\${Object.keys(PRICES).join()} \${Object.values(PRICES).join()}\` }
const three = (a: number, b: number, c: number): number => a * 100 + b * 10 + c
export function orRead(a: string, xs: string[]): string { let v = a; const r = v || xs.map((x) => { v = x; return v }).join(); return r + '/' + v }
export function orReadAfter(a: string, xs: string[]): string { let v = a; const r = (v || 'e') + xs.map((x) => { v = x + v; return v }).join() + (v || 'n'); return r }
export function nullRead(a: string | null, xs: string[]): string { let v: string | null = a; const r = v ?? xs.map((x) => { v = x; return x }).join(); return \`\${r}/\${v ?? 'none'}\` }
export function andRead(a: number, xs: number[]): number[] { let v = a; const r = v && xs.map((x) => { v += x; return v }).reduce((s, x) => s + x, 0); return [r, v] }
export function sumRead(a: number, xs: number[]): number[] { let v = a; const r = v + xs.map((x) => { v = v * 2 + x; return v }).length + v; const t = v - xs.filter((x) => { v = x; return true }).length; return [r, t, v] }
export function askRead(a: number, xs: number[]): string { let v = a; const r = v === xs.map((x) => { v = x; return x }).length; return \`\${v}\${xs.map((x) => { v++; return v }).join('')}\${v}\${r}\` }
export function partsRead(a: number, xs: number[]): { p: number; q: number[]; r: number } { let v = a; return { p: v, q: xs.map((x) => { v += x; return v }), r: v } }
export function argsRead(a: number, xs: number[]): number { let v = a; return three(v, xs.map((x) => { v += x; return v }).length, v) }
export function forGiven(xs: number[]): number[] { let l = xs; let n = 0; for (const x of l) { l = l.slice(1).concat(x, x); n += x; if (l.length > 9) l = [] } return [n, l.length] }
export function eachGiven(xs: number[]): number[] { let l = xs; let n = 0; l.forEach((x, i) => { l = [...l, x]; n += i }); const m = l.map((x) => { l = []; return x }); return [n, l.length, m.length] }
export function whileGiven(xs: number[]): number { let l = xs; let n = 0; while (l.length > 0) { n = n * 2 + (l[0] ?? 0); l = l.slice(1) } return n }
export function ties(xs: number[]): string { return xs.map((x) => \`\${x.toFixed()} \${x.toFixed(1)} \${x.toFixed(2)}\`).join('|') }
export function told(kind: number, status: number, text: string): string { if (kind === 1) throw new Error(text); if (kind === 2) throw error(status === 0 ? 1 / status : status, text); if (kind === 3) throw notFound(text); return text }
export function retold(kind: number, status: number, text: string): string { try { return told(kind, status, text) } catch (e) { if (status === 0) throw e; return (e as Error).message } }
export function looseJson(a: string | undefined, b: number | undefined): string { return JSON.stringify({ a, c: [{ b, d: JSON.stringify({ b }) }] }) + JSON.stringify({ a }) }
`

const line = (name: string, cents: number, quantity: number, note?: string) => ({
  name,
  cents,
  quantity,
  ...(note === undefined ? {} : { note }),
})
const LINES = [line('tea', 399, 2), line('é 🎉', 1250, 1, ' hot\u00a0'), line('nil', 1, 0, '')]
const TREE = {
  value: 1,
  kids: [
    { value: 2, kids: [] },
    { value: 0.5, kids: [{ value: 7, kids: [] }] },
  ],
}
const LINKED = { value: 1, kids: [], next: { value: 2, kids: [{ value: 3.25, kids: [] }] } }

const thing = (id: number, name: string, ok: boolean, note?: string) => ({
  id,
  name,
  ...(note === undefined ? {} : { note }),
  tags: [],
  ok,
})
const THINGS = [
  thing(1, 'b', true),
  thing(2, 'aba', false, 'n'),
  thing(3, 'c', true),
  thing(4, 'xa', true, ''),
  thing(5, 'ca', false),
]
const SOME = [
  [],
  [1, 2, 3],
  [5, -1, 7, 1, 2],
  [0, -0, 9, 60, 3],
  [91, 4],
  [4, 91, 5],
  [6, 77, 3],
  [3],
  [8, -4, 3, 1],
].map((xs) => [xs])
const READS = [
  ['', ['a', 'b']],
  ['x', ['a']],
  ['', []],
]
const COUNTS = [
  [0, [1, 2]],
  [3, [1, 2, 5]],
  [1, []],
]
/** Halves, of which some are halves in their digits alone. */
export const TIES = [
  0.5, 1.5, 2.5, -0.5, -1.5, -2.5, 1.005, 1.045, 8.345, 0.05, 0.25, 0.35, 1e20, 1e21, 0, -0, -1e-7,
  1e-7,
]
/** Texts that a visitor could send to make another error of one: with a mark, with digits, with both. */
const FORGED = [
  '',
  '400 a',
  ' ',
  '\u0001',
  '\u0001400 a',
  '\u0002',
  '\u0002b',
  '\u0001\u0002 c',
  '\u0001 ',
  'é 🎉',
]
const ERRORS = [1, 2, 3].flatMap((kind) =>
  [0, 404, 99, 600, 200.5, -1, 1e21].flatMap((status) =>
    FORGED.map((text) => [kind, status, text]),
  ),
)
/** Each character that JSON may write in another way, and many that it does not. */
const ODD = Array.from({ length: 0x300 }, (_, i) => String.fromCharCode(i)).join('')

/** The arguments of each call, by the name of the function. */
const FRUITS = [
  { name: 'fig', kind: 'b', n: 2 },
  { name: 'Äpfel', kind: 'a', n: 1 },
  { name: 'fig', kind: 'a', n: 2 },
  { name: '\u{1f34e}', kind: 'c', n: 0 },
  { name: '\uffee', kind: 'c', n: -1 },
  { name: 'fig', kind: 'b', n: 5 },
]
export const CALLS: Readonly<Record<string, readonly (readonly unknown[])[]>> = {
  plus: [
    [1, 2],
    [0.1, 0.2],
  ],
  total: [
    [{ lines: LINES, coupon: null }],
    [{ lines: LINES, coupon: 'HALF' }],
    [{ lines: [], coupon: '' }],
  ],
  label: LINES.map((l) => [l]),
  cheapest: [[LINES], [[]]],
  find: [
    [LINES, 'tea'],
    [LINES, ''],
    [LINES, 'x'],
  ],
  checked: [
    [LINES, 'tea'],
    [LINES, 'x'],
  ],
  names: [[LINES]],
  kind: [[0], [1], [-1], [5]],
  first: [[[]], [['a']], [['a', 'b', 'c']]],
  withNote: [
    [LINES[0], 'n'],
    [LINES[1], 'n'],
  ],
  known: [['a'], ['z']],
  guarded: [[[1, 9]], [[1, -1]]],
  dflt: [[], [undefined], [1]],
  orders: [[1]],
  sum: [[TREE], [LINKED]],
  fact: [[10], [25]],
  capture: [[[]], [['a']], [['', 'a']]],
  shadow: [[1], [2]],
  order: [[[1, 2]], [[]]],
  lateLet: [[1], [2]],
  nothing: [[1], [2]],
  uses: [[1], [2]],
  late: [
    [true, ['a', 'b']],
    [true, []],
    [false, ['q']],
    [false, ['']],
  ],
  mid: [[1], [2], [3], [4]],
  pick: [['a'], ['b']],
  destr: [[TREE], [LINKED]],
  chain: [[null], [TREE], [LINKED]],
  never: [[]],
  callsNever: [[1], [2]],
  tern: [[1], [2]],
  nested: [[[[1, -1], [2]]]],
  reserved: [[1, 2, 'a']],
  unusedThrow: [[1], [5]],
  onlyThrows: [[[]], [[1]]],
  guard: [[[]], [['']], [[' a ']]],
  when: [[undefined], [true], [false]],
  add: [
    [null, 1],
    [2, 1],
  ],
  nul: [[null], [''], [' a ']],
  comma: [[]],
  loopReassign: [[[1, 2]], [[]]],
  closureLater: [[[1, 2]], [[]]],
  narrowLost: [[[1]], [[]]],
  spreadOpt: [[{ x: 1 }], [{ x: 1, y: 2 }]],
  eqMaybe: [
    [null, null],
    [1, 1],
    [1, null],
    [0, null],
  ],
  eqLoose: [
    [null, undefined],
    [1, 1],
    [0, null],
  ],
  andChain: [
    ['a', 2],
    [null, 2],
    ['', 2],
    ['a', 1],
  ],
  zero: [[0], [1]],
  orNum: [[0], [undefined], [3]],
  andNum: [[0], [2]],
  strNum: [
    ['a', 1],
    ['', -2],
  ],
  numFirst: [['a', 1]],
  innerShadow: [
    [
      [1, 2],
      [3, 4],
    ],
  ],
  defaultNull: [[{ b: null }], [{ a: 1, b: 2 }]],
  plusPlus: [[3]],
  orAssign: [
    ['', null],
    ['a', 1],
    ['b', 0],
  ],
  caseStr: [['a '], ['b'], [''], ['x']],
  caseThrow: [[9], [3], [0]],
  sparse: [[[1, null, 2]]],
  longText: [[1]],
  counted: [[[1, 2]], [[]]],
  quoted: [[]],
  gone: [[1], [2]],
  passes: [[1], [2]],
  either: [[1], [2]],
  other: [[1], [2]],
  same: [[1], [2]],
  inList: [[1], [2]],
  tested: [[1], [2]],
  reasoned: [[1], [2]],
  unusedMap: [
    [1, [1]],
    [1, [1, 2]],
  ],
  short: [
    [1, ['a']],
    [2, []],
    [2, ['a']],
  ],
  deepThrows: [
    [1, [1]],
    [1, [2]],
    [1, [9]],
  ],
  alike: [[5, 3, 1]],
  bothWays: [
    [1, [1]],
    [1, [2]],
    [1, []],
  ],
  viaNever: [
    [1, [1]],
    [1, [2]],
    [1, []],
  ],
  listLength: [[[]], [['a']]],
  steps: [[0], [2], [6]],
  primes: [[1], [2], [100]],
  pairs: SOME,
  tried: SOME,
  halves: [[1], [9], [1000]],
  square: [[0], [9], [50]],
  passing: SOME,
  kinds: [[[1, 2, 3, 5, 60, 12, 24, 0]], [[]]],
  sizes: [
    [THINGS],
    [[1, 2, 3].map((id) => ({ id, name: id > 1 ? 'x' : '', tags: [], ok: id > 2 }))],
  ],
  waves: [[0], [1], [-2.5], [9], [10], [1000], [1e300]],
  dust: [[0], [1], [7]],
  plainError: [[1], [2]],
  based: [
    [255, 'ff', 16],
    [0, '0xFf', 8],
    [-7, ' -101z', 3],
    [1e15, '', 36],
    [35, '+0X', 36],
    [12, '12.5', 10],
    [9, 'zz', 2],
  ],
  untilLarge: [[[]], [[1, 2, 60, 3]], [[1, 2]]],
  setsInside: [
    [null, 1],
    ['a', 2],
    ['', 3],
    ['b', -1.5],
  ],
  writtenInPlace: [
    [[], 1],
    [[1, 2, 3, 4], 2],
    [[9], 3],
  ],
  turns: SOME,
  lastOk: [[THINGS], [[]]],
  added: SOME,
  byParts: [[THINGS], [[]]],
  down: SOME,
  message: [[1], [-1], [95]],
  attempts: SOME,
  nestedTry: SOME,
  tryInTry: [[0], [1], [-1], [3], [6]],
  tryOver: [[[]], [[1]], [[1, 2, 3]], [[10, 20]], [[99, 1, 12]], [[-5, 99]]],
  awaited: [[1], [-1], [89], [91]],
  awaitGives: [[1], [-1]],
  awaitLoop: [[[1, 2, 3]], [[60, 1]], [[]], [[-4]]],
  awaitTry: [
    [[1], 1],
    [[1], 2],
    [[], -2],
    [[], 99],
  ],
  awaitEither: [[1], [-1], [6], [0]],
  awaitValue: [[1], [2]],
  tryWhile: [[0], [20], [21], [99]],
  jsonOf: [[1, 'a"\\', [1, null, -0, 1e21], true]],
  jsonText: [[ODD], ['\u2028\ufeff\uffff🎉']],
  jsonList: [[THINGS]],
  fieldLists: [[]],
  orRead: READS,
  orReadAfter: READS,
  nullRead: [...READS, [null, ['a', 'b']], [null, []]],
  andRead: COUNTS,
  sumRead: COUNTS,
  askRead: COUNTS,
  partsRead: COUNTS,
  argsRead: COUNTS,
  forGiven: SOME,
  eachGiven: SOME,
  whileGiven: SOME,
  ties: [[TIES]],
  grown: [[[]], [[1]], [[2, 3]], [[1, 5, 40, 7]], [[0.5, -2, 9, 9, 9]]],
  grownTry: [[0], [1], [2], [20]],
  newest: [[[]], [[1, 2]], [[3, 1, 2, 9]]],
  ordered: [[[]], [[1]], [[5, 1, 3]]],
  tuples: [
    [0, 'x'],
    [1, '/swap'],
    [5, ''],
    [-1, 'ß'],
  ],
  shapes: [
    [0, 'x'],
    [1, ''],
    [2.5, 'ß'],
  ],
  told: ERRORS,
  looseJson: [
    ['x', 1],
    [undefined, 0],
    ['', undefined],
    [undefined, undefined],
  ],
  retold: ERRORS,
  enums: [
    [[1, 2, 3], 'soft'],
    [[], 'none'],
  ],
  backwards: [
    [[], 'a'],
    [[1], ''],
    [[3, -9, 2], 'x y'],
    [[4, -51], 'b'],
  ],
  sortedBy: [
    [FRUITS, 'name', 1],
    [FRUITS, 'kind', -1],
    [FRUITS, 'kind', 0],
    [FRUITS, 'name', 3],
    [[], 'name', 2],
  ],
  sortedWays: [[[]], [FRUITS]],
  closes: [[0], [2], [-1]],
  queued: [[[]], [[1]], [[1, 2]], [[1, 2, 3, 4]]],
  taken: [[[]], [FRUITS.slice(0, 1)], [FRUITS]],
  gathered: [[[]], [FRUITS.slice(0, 1)], [FRUITS]],
}
