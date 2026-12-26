/** Functions as an app writes them, which all have a form in Duoryn. */
export const EXAMPLES = `import { error, notFound } from 'fyrqo/server'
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

/** The arguments of each call, by the name of the function. */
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
}
