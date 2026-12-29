/** Objects that a server in Duoryn reads by a name that it works out. */

/** Every name that a table may be asked for: those in it, others, and those that every object of JavaScript answers to. */
const NAMES = ['b', 'a', '10', '2', '01', 'none', 'é"\\', '', '4294967294', '4294967295', '-1']
const INHERITED = ['constructor', 'toString', '__proto__', 'hasOwnProperty', '__lookupGetter__']

export const TABLE_FILES: Readonly<Record<string, string>> = {
  'src/lib/tables.ts': `export type Table = Record<string, number>
export interface Price { net: number; note?: string }
export const LABELS = { open: 'Open', closed: 'Closed', gone: 'Gone' } as const
export type State = keyof typeof LABELS
export const MODULES = {
  swap: { name: 'Swap', link: ['/swap', 'Swap now'], art: 'coin' },
  stake: { name: 'Stake', link: ['/stake', 'Stake now'] },
} as const
export const STARTS: Record<string, number> = { b: 1, '10': 2, a: 3, '2': 4, '01': 5, '4294967295': 6, '4294967294': 7 }
export const isState = (text: string): text is State => text === 'open' || text === 'closed' || text === 'gone'
export const label = (state: State) => LABELS[state]
export const more = (table: Table, name: string, by: number): Table => ({ ...table, [name]: by, last: by + 1 })
export const total = (table: Table) => Object.values(table).reduce((sum, one) => sum + one, 0)
export const count = (labels: Record<string, string>) => Object.keys(labels).length
export type Pair = [name: string, price: Price]
export const COLUMNS = [
  ['id', 'Number', true],
  ['name', 'Name', false],
] as const
export const pairs = (prices: Record<string, Price>): Pair[] => Object.entries(prices)
export const cheap = (all: Pair[]) => all.filter(([, { net }]) => net < 4).map(([name, { net }]): [string, number] => [name, net])
export const swapped = ([a, b]: [string, number]): [number, string] => [b, a]
export const columnOf = (key: string) => COLUMNS.find(([id]) => id === key)
export function priced(names: string[]) {
  const all: Record<string, Price> = {}
  return names.reduce((prices, name) => ({ ...prices, [name]: { net: name.length } }), all)
}
`,
  'src/routes/grow/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
interface Row { kind: string; n: number }
interface Sums { all: number; least: number | null; names: string[]; by: Record<string, number> }
export const GET: EndpointHandler = ({ url }) => {
  const rows = (url.searchParams.get('q') ?? 'b,a,b,10,2').split(',').map((kind, i): Row => ({ kind, n: i + 0.5 }))
  const counts: Record<string, number> = {}
  const byKind: Record<string, Row[]> = {}
  const texts: { [kind: string]: string[] } = {}
  const sums: Sums = { all: 0, least: null, names: [], by: {} }
  const last: Record<string, Row> = { first: rows[0] ?? { kind: '', n: 0 } }
  for (const row of rows) {
    counts[row.kind] = (counts[row.kind] ?? 0) + 1
    ;(byKind[row.kind] ??= []).push(row)
    texts[row.kind] ??= []
    texts[row.kind]!.push(row.kind + row.n)
    sums.all += row.n
    sums.all++
    if (sums.least === null || sums.least > row.n) sums.least = row.n
    sums.names.push(row.kind)
    last[row.kind] = row
    last[row.kind + '!'] ??= row
  }
  const squares: number[] = []
  for (let i = 0; i < rows.length; i++) squares[i] = i * i
  squares[0] = -1
  sums.by = counts
  last.total = { kind: 'total', n: rows.length }
  return json({ counts, byKind, texts, sums, last, squares, kinds: Object.keys(byKind) })
}
`,
  'src/lib/big.ts': `export const DECIMALS = 10n ** 18n
const PLACES = 6
export const UNIT = { size: 10n ** BigInt(PLACES), all: [LARGEST_OF(8), 3n] as const }
function LARGEST_OF(bits: number) { return (1n << BigInt(bits)) - 1n }
export const LARGEST = 115792089237316195423570985008687907853269984665640564039457584007913129639935n
/** An amount in its smallest unit as people read it. */
export function shown(amount: bigint, decimals = 18): string {
  const sign = amount < 0n ? '-' : ''
  const size = amount < 0n ? -amount : amount
  const unit = 10n ** BigInt(decimals)
  const rest = (size % unit).toString().padStart(decimals, '0').replace(/0+$/, '')
  return sign + String(size / unit) + (rest ? '.' + rest : '')
}
export function units(text: string, decimals: number): bigint {
  const [whole = '0', part = ''] = text.split('.')
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(part.padEnd(decimals, '0').slice(0, decimals))
}
export const total = (all: { amount: bigint }[]) => all.reduce((sum, { amount }) => sum + amount, 0n)
export const most = (a: bigint, b: bigint) => (a > b ? a : b)
`,
  'src/routes/big/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
import { UNIT, DECIMALS, LARGEST, most, shown, total, units } from '../../lib/big'
export const GET: EndpointHandler = ({ url }) => {
  const text = url.searchParams.get('n') ?? '0'
  const n = BigInt(text)
  const balances: Record<string, bigint | undefined> = { [text]: n, all: LARGEST }
  const some = n % 2n === 0n ? n : undefined
  return json([
    String(n),
    \`\${n * n - 1n}\`,
    (n / 7n).toString(),
    String(n % 7n),
    String(-n),
    String(n ** 3n),
    String(n << 5n),
    String(n >> 3n),
    String(n >> -2n),
    String(n & 0xffn),
    String(n & LARGEST),
    String(LARGEST ^ n),
    String(n | -8n),
    String(n | (1n << 200n)),
    String(n ^ -LARGEST),
    String(~n),
    String(~(n & n)),
    [0, 1, 2, 64].map((i) => ((n >> BigInt(i)) & 1n) === 1n),
    String((12n & 10n) + (12n | 3n) + (12n ^ -5n)),
    n === 0n,
    String(UNIT.size + UNIT.all[0] + UNIT.all[1]),
    n !== DECIMALS,
    n < 5,
    n >= DECIMALS,
    !n,
    n ? 'some' : 'none',
    Number(n),
    Number(n * LARGEST),
    String(BigInt(Number(n % 1000n) + 2 ** 60)),
    String(BigInt(n > 0n)),
    String(most(n, 3n)),
    shown(n),
    shown(n, 2),
    String(units('12.0345', 6)),
    String(total([{ amount: n }, { amount: LARGEST }])),
    String(balances[text] ?? 'nothing'),
    some === n,
    some === undefined ? 'odd' : String(some + 1n),
    n.toString().length,
    10 ** Number(n % 9n > 0n ? n % 9n : 2n) + 2 ** 1000 + (-3) ** 3 + 7 ** 0,
  ])
}
`,
  'src/routes/amount/+page.tsx': `import type { PageProps } from 'fyrqo'
import { shown } from '../../lib/big'
const Amount = (props: { of: bigint; label?: string }) => (
  <p title={String(props.of)} class={{ none: !props.of }}>{props.label} {String(props.of)} {shown(props.of)} {props.of > 10n && <b>{(props.of * 2n).toString()}</b>}</p>
)
export default function Page({ url }: PageProps) {
  return <Amount of={BigInt(url.searchParams.get('n') ?? '1')} label="Sum" />
}
`,
  'src/routes/ask/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
import { cheap, columnOf, count, isState, LABELS, label, more, pairs, priced, STARTS, swapped, total } from '../../lib/tables'
export const GET: EndpointHandler = ({ url }) => {
  const name = url.searchParams.get('name') ?? ''
  const table = more(STARTS, name, 9)
  const other: Record<string, number | undefined> = { [name]: undefined, x: 1 }
  const prices = priced([name, 'zz', name + '1', '7'])
  const FROZEN = Object.freeze({ x: 1, name })
  const list = [...['p', name].values()].map((one, i) => one.repeat(i * 1.6) + '-'.repeat(name.length))
  for (const [key, value] of Object.entries(table)) list.push(key + '=' + value)
  for (const [i, one] of ['x', name].entries()) list.push(i + one)
  for (const i of ['x', name].keys()) list.push('#' + i)
  const [id, title, wide] = columnOf(name === 'a' ? 'id' : 'name') ?? ['none', 'None', false]
  const both = swapped([name, 3])
  return json({
    list,
    column: { id, title, wide },
    both,
    second: both[1].length + both.length,
    pairs: pairs(prices),
    cheap: cheap(pairs(prices)),
    again: Object.fromEntries(cheap(pairs(prices))),
    texts: Object.fromEntries(['q', name].map((one) => [one, one + '!'])),
    labels: Object.entries(LABELS),
    has: [Object.hasOwn(table, name), Object.hasOwn(LABELS, name), Object.hasOwn(FROZEN, 'x')],
    mixed: Object.entries({ a: 1, b: 2 }).map(([key, n]) => ({ [key]: n })),
    made: [name, name.length, null, name === 'a'],
    found: STARTS[name] ?? null,
    twice: (table[name] ?? 0) * 2,
    dotted: table.last,
    label: isState(name) ? label(name) : 'none',
    keys: Object.keys(table),
    values: Object.values(table),
    table,
    other,
    prices,
    price: prices[name]?.net,
    total: total(table),
    count: count(LABELS),
    empty: {} as const,
    one: { [name + '!']: name },
  })
}
`,
  'src/routes/+page.tsx': `import { For, type PageProps } from 'fyrqo'
import { COLUMNS, MODULES, STARTS } from '../lib/tables'
const Module = (props: { module: keyof typeof MODULES }) => {
  const m = MODULES[props.module]
  return <section class="module"><h2>{m.name}</h2><a href={m.link[0]}>{m.link[1]}</a></section>
}
const Bar = (props: { balances: Record<string, number | undefined>; of: string }) => <b>{props.balances[props.of] ?? 'nothing'}</b>
export default function Page({ url }: PageProps) {
  const name = url.searchParams.get('name') ?? 'a'
  return (
    <main>
      <Module module="swap" />
      <Module module={name === 'a' ? 'stake' : 'swap'} />
      <Bar balances={STARTS} of={name} />
      <dl>{Object.entries(STARTS).map(([key, value]) => <div class={[key === name && 'on', 'row']}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>
      <For each={COLUMNS}>{([id, title, wide]) => <th class={{ wide }} id={id}>{title}</th>}</For>
      <ul>{Object.keys(STARTS).map((key) => <li>{key}: {STARTS[key]}</li>)}</ul>
    </main>
  )
}
`,
}

const asked = (names: readonly string[]): string[] =>
  ['/ask', '/'].flatMap((path) => names.map((name) => `${path}?name=${encodeURIComponent(name)}`))

export const TABLE_PATHS = asked([...NAMES, 'open'])
const NUMBERS = [
  '0',
  '7',
  '-7',
  '-0',
  '%2B12',
  ' 42 ',
  '',
  '8000000000000000000000000001',
  '-123456789012345678901234567890',
]
export const GROW_PATHS = [
  '/grow',
  '/grow?q=',
  '/grow?q=x,x,x,2,1,x',
  '/grow?q=length,name,__proto',
  '/grow?q=toString',
]
/** `__proto__` is no name like others. */
export const GROW_OTHERS = ['/grow?q=a,__proto__,b', '/grow?q=constructor,valueOf']
export const BIG_PATHS = ['/big', '/amount'].flatMap((path) => NUMBERS.map((n) => `${path}?n=${n}`))
/** What is no number is an error of JavaScript, and one with a base is read by it. */
export const BIG_OTHERS = ['1.5', 'abc', '0x1f', '1n', '--1', '1_000'].map((n) => `/big?n=${n}`)

/** Those that only the JavaScript can answer. */
export const INHERITED_PATHS = asked(INHERITED)

/** Dates: what they say, how texts are read, and what is left to JavaScript. */
export const DATE_FILES = {
  'src/routes/date/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
interface Event { name: string; at: Date; until: Date | null }
const FIRST = new Date(0)
const shown = (at: Date) => at.toISOString().slice(0, 10)
export const GET: EndpointHandler = ({ url }) => {
  const at = new Date(url.searchParams.get('t') ?? '2026-02-28T23:59:59.999Z')
  const time = at.getTime()
  if (Number.isNaN(time)) return json({ none: true, at, parts: [at.getUTCDay(), at.valueOf()] })
  const next = new Date(time + 86400000)
  const event: Event = { name: shown(at), at, until: time % 2 ? next : null }
  const parts = [at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate(), at.getUTCDay(), at.getUTCHours(), at.getUTCMinutes(), at.getUTCSeconds(), at.getUTCMilliseconds()]
  const all = [next, at, FIRST].filter((one) => one > FIRST)
  return json({ event, parts, all, later: next > at, between: Number(next) - Number(at), days: Math.floor((+at - +FIRST) / 86400000), until: event.until?.getUTCDate() ?? 0, some: event.until ? 'yes' : 'no', copy: new Date(at), month: new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 0)).getUTCDate() })
}
`,
  'src/routes/number/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = ({ url }) => {
  const at = new Date(Number(url.searchParams.get('n')))
  return json({ at, time: at.getTime(), year: at.getUTCFullYear(), day: at.getUTCDay() })
}
`,
  'src/routes/utc/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = ({ url }) => {
  const [y = 2026, m = 0, d = 1, h = 0] = (url.searchParams.get('q') ?? '2026').split(',').map(Number)
  return json({ all: Date.UTC(y, m, d, h, 59, 59.9, 1), few: Date.UTC(y, m), one: Date.UTC(y) })
}
`,
  'src/routes/text/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = ({ url }) => json({ at: new Date(Number(url.searchParams.get('n'))).toISOString() })
`,
  'src/routes/parse/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = ({ url }) => json({ at: Date.parse(url.searchParams.get('t') ?? '') })
`,
  'src/routes/now/+page.tsx': `const seconds = (from: Date) => Math.floor((Date.now() - from.getTime()) / 1000)
export default function Now() {
  const now = new Date()
  return <p title={new Date().toISOString().slice(0, 2)}>{seconds(now)}</p>
}
`,
}
const DATE_TEXTS = [
  '2026-02-28',
  '2026-02-31',
  '2026-02-32',
  '2026-13-01',
  '2026-00-10',
  '2026',
  '2026-07',
  '2024-02-29T12:00Z',
  '2026-12-12T15:15:30+05:30',
  '2026-12-12T09:45:30.123-08:00',
  '2026-12-12T10:00:00.5Z',
  '2026-12-12T10:00:00.12345Z',
  '2026-12-12T24:00Z',
  '2026-12-12T25:00Z',
  '2026-12-12T10:60Z',
  '+012026-01-01',
  '-000001-01-01T00:00Z',
  '0000-01-01',
  '0099-12-31',
  '9999-12-31T23:59:59.999Z',
  '1969-12-31T23:59:59.999Z',
  '1600-02-29',
  'nothing',
  '',
]
const DATE_NUMBERS = [
  '0',
  '-1',
  '1.9',
  '-1.9',
  '8640000000000000',
  '-8640000000000000',
  '1e9',
  '-62198755200000',
  '1709164800000',
]
export const DATE_PATHS = [
  ...DATE_TEXTS.flatMap((t) =>
    ['/date', '/parse'].map((path) => `${path}?t=${encodeURIComponent(t)}`),
  ),
  ...DATE_NUMBERS.flatMap((n) => [`/number?n=${n}`, `/text?n=${n}`]),
  ...['8640000000000001', 'NaN', 'Infinity', 'x'].map((n) => `/number?n=${n}`),
  ...[
    '2026,1,29',
    '99,0,1',
    '100,0,1',
    '-1,0,1',
    '2026,-1,0',
    '2026,25,400,50',
    '1e9',
    '2026.9,1.9,1.9',
    'x',
    '275760,8,13',
    '275760,8,14',
  ].map((q) => `/utc?q=${q}`),
  '/now',
]
/** What each JavaScript engine reads its own way, a time of the server's own zone, and one that no date has. */
export const DATE_OTHERS = [
  ...[
    '2026-12-12T10:00',
    '12 Dec 2026',
    '2026-1-1',
    '2026-12-12 10:00Z',
    '-000000-01-01',
    '2026-12-12T10Z',
    '2026-12-12Z',
  ].flatMap((t) => [`/date?t=${encodeURIComponent(t)}`, `/parse?t=${encodeURIComponent(t)}`]),
  '/text?n=NaN',
  '/text?n=8640000000000001',
]
