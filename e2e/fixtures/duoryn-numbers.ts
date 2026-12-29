/** Numbers as text of American English. */

const page = (code: string): string => `import { type EndpointHandler, json } from 'fyrqo/server'
import { useful } from '../../useful'
const some = (): number[] => [
  0, -0, 1, -1, 9, 10, 99, 100, 999, 1000, 1001, 9999, 10_000, 12_345, 99_949, 99_950, 100_000, 999_499, 999_500, 999_949,
  999_950, 999_999, 1_000_000, 1_234_567, 12_345_678, 999_999_999, 1e9, 1.5e12, 999e12, 1e15, 12_345_678_901_234_567, 1e21,
  1.5e21, 1e100, 0.1, 0.5, 1.5, 2.5, 0.05, 0.005, 1.005, 0.0005, 0.00049, 0.01234, 0.099, 0.0996, 0.95, 0.995, 9.95, 9.96, 9.99,
  99.5, 0.1 + 0.2, 1e-7, 1.5e-7, 5e-324, 123.456, 1234.5678, 1.7976931348623157e308, Number.NaN, Infinity, -Infinity, 999.95, 999.995,
]
const all = (each: (n: number) => string): string[] => some().flatMap((n) => [each(n), each(-n)])
export const GET: EndpointHandler = ({ url }) => {
  const [least, most] = [url.searchParams.get('least'), url.searchParams.get('most')].map((n) => Number(n ?? 2))
  ${code}
}
`
export const NUMBER_FILES = {
  'src/useful.ts': `export const useful = (n: number, digits = 4): string =>
  n !== 0 && Math.abs(n) < 10 ** -digits ? '<' + 10 ** -digits : n.toLocaleString('en-US', { maximumFractionDigits: digits })
`,
  'src/routes/plain/+server.ts': page(
    `return json({ usual: all((n) => n.toLocaleString('en-US')), format: all((n) => new Intl.NumberFormat('en-US').format(n)), useful: all(useful), alone: all((n) => n.toLocaleString('en-US', { useGrouping: false })) })`,
  ),
  'src/routes/digits/+server.ts': page(
    `return json({
    none: all((n) => n.toLocaleString('en-US', { maximumFractionDigits: 0 })), two: all((n) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })),
    least: all((n) => n.toLocaleString('en-US', { minimumFractionDigits: 5 })), eight: all((n) => n.toLocaleString('en-US', { maximumFractionDigits: 8 })),
    both: all((n) => n.toLocaleString('en-US', { minimumFractionDigits: least!, maximumFractionDigits: most! })), most: all((n) => n.toLocaleString('en-US', { maximumFractionDigits: most! })),
  })`,
  ),
  'src/routes/short/+server.ts': page(
    `return json({
    free: all((n) => n.toLocaleString('en-US', { notation: 'compact' })), two: all((n) => n.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 2 })),
    one: all((n) => new Intl.NumberFormat('en', { notation: 'compact', minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(n)),
  })`,
  ),
  'src/routes/big/+server.ts': page(
    `const bigs = [0n, 7n, -999n, 1000n, 1234567n, -12345678901234567890n, 999950n, 10n ** 40n]
  const maybe = url.searchParams.get('q')?.length
  return json({ usual: bigs.map((n) => n.toLocaleString('en-US')), two: bigs.map((n) => n.toLocaleString('en-US', { minimumFractionDigits: 2 })), short: bigs.map((n) => n.toLocaleString('en-US', { notation: 'compact' })), maybe: maybe?.toLocaleString('en-US') ?? 'none' })`,
  ),
  'src/routes/most/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
const left = (from: number, secs: number, step = 7): string => {
  let days = 0
  while (secs > step) {
    secs -= step
    days++
  }
  if (from) from = -from
  return [from, secs, days].join()
}
const cut = ({ text, size }: { text: string; size: number }, end = '.'): string => {
  if (text.length > size) text = text.slice(0, size) + end
  return text
}
export const GET: EndpointHandler = ({ url }) => {
  const list = (url.searchParams.get('q') ?? '3,1,2').split(',').map(Number)
  const signs = list.map((n) => {
    n *= 2
    return n > 2 ? 'more' : 'less'
  })
  return json({
    max: Math.max(...list), min: Math.min(...list), more: Math.max(...list, 5, ...list.map((n) => -n)), none: String(Math.max(...list.filter((n) => n > 99))),
    left: list.map((n) => left(n, n * 5)), sum: list.reduce((sum, n) => { sum += n; return sum }, 0), signs, cut: cut({ text: list.join(' '), size: 4 }),
  })
}
`,
  'src/routes/other/+server.ts': page(
    `return json({ de: (1234.5).toLocaleString('de-DE'), percent: (0.5).toLocaleString('en-US', { style: 'percent' }) })`,
  ),
}
export const NUMBER_PATHS = [
  '/plain',
  ...['', '?least=0', '?least=3&most=6', '?least=1.5&most=3.9', '?most=20'].map(
    (q) => `/digits${q}`,
  ),
  '/short',
  '/big',
  '/big?q=abc',
  ...['', '?q=', '?q=x,1', '?q=-0,0', '?q=100,-5.5,1e3'].map((q) => `/most${q}`),
]
/** Digits that JavaScript refuses, and languages that the program does not know. */
export const NUMBER_OTHERS = [
  '/digits?least=3&most=1',
  '/digits?most=101',
  '/digits?least=-1',
  '/digits?most=x',
  '/other',
]
