/** What `Intl` writes, in many languages. */

const LANGUAGES = [
  'en-US',
  'en-GB',
  'en-IN',
  'de',
  'fr',
  'es',
  'pt',
  'pl',
  'ru',
  'ar-EG',
  'hi',
  'th',
  'ja',
  'my',
  'tr',
  'sv',
]
const NUMBERS = [
  '{}',
  "{ style: 'percent', maximumFractionDigits: 1 }",
  "{ style: 'currency', currency: 'EUR' }",
  "{ style: 'currency', currency: 'USD', currencySign: 'accounting' }",
  "{ style: 'unit', unit: 'kilometer-per-hour' }",
  '{ minimumIntegerDigits: 2, useGrouping: false }',
  "{ signDisplay: 'always', minimumFractionDigits: 2 }",
]
const SHORT = ["{ notation: 'compact' }", "{ notation: 'compact', maximumFractionDigits: 2 }"]
const DATES = [
  "{ timeZone: 'UTC' }",
  "{ timeZone: 'UTC', dateStyle: 'full', timeStyle: 'medium' }",
  "{ timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }",
  "{ timeZone: 'UTC', hour: 'numeric', hour12: true, weekday: 'long' }",
  "{ timeZone: 'UTC', year: '2-digit', month: 'long' }",
]

const all = (kind: string, options: readonly string[], languages: readonly string[]): string =>
  languages
    .flatMap((l) => options.map((o) => `new Intl.${kind}('${l}', ${o}).format(n)`))
    .join(',\n    ')

export const FORMAT_FILES = {
  'src/routes/numbers/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = ({ url }) => {
  const n = Number(url.searchParams.get('n'))
  return json([
    ${all('NumberFormat', NUMBERS, LANGUAGES)},
    ${all('NumberFormat', SHORT, ['en-US', 'de', 'ja', 'hi', 'sv'])},
  ])
}
`,
  'src/routes/dates/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = ({ url }) => {
  const n = Number(url.searchParams.get('n'))
  return json([
    ${all('DateTimeFormat', DATES, LANGUAGES)},
  ])
}
`,
  'src/lib/formats.ts': `export const day = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' })
const regions = new Intl.DisplayNames(['en'], { type: 'region' })
export const region = (code: string) => regions.of(code)
export const money = (n: number | bigint, digits: number) => new Intl.NumberFormat('de', { style: 'currency', currency: 'EUR', maximumFractionDigits: digits }).format(n)
`,
  'src/routes/shown/+page.tsx': `import type { PageProps } from 'fyrqo'
import { day, money, region } from '../../lib/formats.ts'
export default ({ url }: PageProps<'/shown'>) => {
  const n = Number(url.searchParams.get('n') ?? '0')
  const code = url.searchParams.get('code') ?? 'DE'
  const time = new Date(n)
  const shares = new Intl.NumberFormat('en', { style: 'percent' })
  const currency = new Intl.DisplayNames('fr', { type: 'currency' })
  return <main title={day.format(time)}>
    <b>{region(code)} {currency.of('usd')} {money(n, 1)} {money(12345678901234567890n, 3)}</b>
    <i>{shares.format(n / 7)} {n.toLocaleString('de')} {n.toLocaleString('en-IN', { minimumFractionDigits: code.length })}</i>
    <u>{time.toLocaleDateString('de', { timeZone: 'UTC' })} {time.toLocaleTimeString('en', { timeZone: 'UTC' })} {time.toLocaleString('fr', { timeZone: 'UTC' })} {time.toLocaleDateString('es', { timeZone: 'UTC', month: 'long' })}</u>
  </main>
}
`,
}

const AMOUNTS = [
  '0',
  '-0',
  '7',
  '-1234.5',
  '999.995',
  '12345.678',
  '999999',
  '1e21',
  '0.000123',
  'x',
  '-Infinity',
  '98765432109',
]
const TIMES = ['0', '1798545600000', '-2208988800000', '951782399999.5', '253402300799999']

export const FORMAT_PATHS = [
  ...AMOUNTS.map((n) => `/numbers?n=${n}`),
  ...TIMES.map((n) => `/dates?n=${n}`),
  ...['/shown', '/shown?n=1798545600000&code=in', '/shown?n=-5&code=qq'],
]
/** What JavaScript answers itself: dates that are none, old ones of a calendar with other days then, and codes of another form. */
export const FORMAT_OTHERS = [
  '/dates?n=x',
  '/dates?n=-62198755200000',
  '/dates?n=253402300800000',
  '/shown?code=419',
]
