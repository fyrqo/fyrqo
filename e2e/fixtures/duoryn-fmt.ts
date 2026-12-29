/** `fyrqo/fmt`, whose functions the program has compiled from Fyrqo's own file. */

const page = (code: string): string => `import { type EndpointHandler, json } from 'fyrqo/server'
import { bytes, date, number, plural, toTime } from 'fyrqo/fmt'
const some = (): number[] => [0, -0, 1, -1, 999, 1000, -1234.5, 1234567.891, 0.005, 1e21, 1e-7, Number.NaN, Infinity, 12345678901]
export const GET: EndpointHandler = ({ url }) => {
  const q = url.searchParams.get('q') ?? '2026-12-08T10:05:09.123Z'
  ${code}
}
`
export const FMT_FILES = {
  'src/routes/number/+server.ts': page(
    `return json({ plain: some().map((n) => number(n)), two: some().map((n) => number(n, { decimals: 2 })), de: some().map((n) => number(n, { separator: '.', point: ',' })), many: some().map((n) => plural(n, 'post')), child: [1, 2].map((n) => plural(n, 'child', 'children')) })`,
  ),
  'src/routes/bytes/+server.ts': page(
    'return json([...some(), 1023, 1024, 1536, 10240, 1048575, 1048576, 5e9, 5e15].map((n) => bytes(n)))',
  ),
  'src/routes/date/+server.ts': page(
    `return json({ day: date(q), long: date(q, 'ddd, D MMMM YYYY [at] HH:mm:ss'), short: date(toTime(q), 'MMM M DD/MM/YYYY'), at: String(toTime(q)), odd: date(q, '[[]] [YYYY YYYY'), zero: date(0), past: date(-62198755200000), wrong: date(9e15) })`,
  ),
}
export const FMT_PATHS = [
  '/number',
  '/bytes',
  ...[
    '',
    '2024-02-29',
    '2026-12-08 10:00',
    '2026-12-08T10:00:00%2B05:30',
    '2026-12-08T10:00-0800',
    '2026-12-08Z',
    '2026-13-45T25:61:61',
    '0001-01-01',
    '0099-12-31T23:59:59.9999999Z',
    ' 2026-12-08 ',
    '9999-12-31',
    'x',
    '2026-1-1',
  ].map((q) => (q ? `/date?q=${q}` : '/date')),
]
