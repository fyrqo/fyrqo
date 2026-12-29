/**
 * Formatting helpers that give the same output on the TS and Rust runtimes (no `Intl`, no
 * local time zone): numbers, plurals, dates and sizes. Portable server code uses these.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const MONTHS_LONG = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export interface NumberOptions {
  /** Digits after the point (rounded like `toFixed`). Default: as many as needed. */
  decimals?: number
  /** Thousands separator. Default `,`. */
  separator?: string
  /** Decimal point. Default `.`. */
  point?: string
}

/** `1234567.891` → `1,234,567.891`; with `{ decimals: 2 }` → `1,234,567.89`. */
export function number(n: number, options: NumberOptions = {}): string {
  if (!Number.isFinite(n)) return String(n)
  const text = options.decimals === undefined ? String(n) : n.toFixed(options.decimals)
  if (/e/i.test(text)) return text
  const negative = text.startsWith('-')
  const [int = '', frac] = (negative ? text.slice(1) : text).split('.')
  const sep = options.separator ?? ','
  let grouped = ''
  for (let i = 0; i < int.length; i++) {
    if (i > 0 && (int.length - i) % 3 === 0) grouped += sep
    grouped += int[i]
  }
  return `${negative && Number(text) !== 0 ? '-' : ''}${grouped}${frac === undefined ? '' : (options.point ?? '.') + frac}`
}

/** `plural(1, 'post')` → `1 post`; `plural(3, 'post')` → `3 posts`; irregular: `plural(2, 'child', 'children')`. */
export function plural(n: number, one: string, other = `${one}s`): string {
  return `${number(n)} ${n === 1 ? one : other}`
}

/**
 * Milliseconds since the epoch from a number or an ISO date (`2026-12-08`, `2026-12-08T10:00:00Z`). UTC unless an offset is given.
 * The text, trimmed, is `YYYY-MM-DD`, optionally `T` or a space and `HH:mm`, `:ss` and a fraction (the first three digits
 * count), optionally `Z`, `±HH:mm` or `±HHmm` (after a date alone too). Fields roll over as in `Date.UTC`. Anything else,
 * a value that is no number or string included, is `NaN`. The Rust runtime reads the same grammar.
 */
export function toTime(value: number | string): number {
  if (typeof value === 'number') return value
  if (typeof value !== 'string') return Number.NaN
  const m =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(
      value.trim(),
    )
  if (!m) return Number.NaN
  const [, y, mo, d, h = '0', mi = '0', s = '0', ms = '0', zone] = m
  // 400 years on and back (146,097 days): `Date.UTC` reads a year from 0 to 99 as 1900 to 1999.
  let t =
    Date.UTC(
      Number(y) + 400,
      Number(mo) - 1,
      Number(d),
      Number(h),
      Number(mi),
      Number(s),
      Number(ms.padEnd(3, '0')),
    ) - 12_622_780_800_000
  if (zone && zone !== 'Z') {
    const sign = zone[0] === '-' ? -1 : 1
    const digits = zone.slice(1).replaceAll(':', '')
    t -= sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2))) * 60_000
  }
  return t
}

/**
 * Formats a date in UTC. Tokens: `YYYY`, `MM`, `M`, `DD`, `D`, `HH`, `mm`, `ss`, `MMMM`
 * (January), `MMM` (Jan), `ddd` (Mon). Text in `[brackets]` is kept. Default `YYYY-MM-DD`.
 */
export function date(value: number | string, pattern = 'YYYY-MM-DD'): string {
  const d = new Date(toTime(value))
  // A finite time past a Date's range (±8.64e15) is an Invalid Date too.
  if (Number.isNaN(d.getTime())) return 'Invalid Date'
  const two = (n: number): string => String(n).padStart(2, '0')
  // Tried in this order at each position, as Rust's `fmt::date` does.
  const tokens: [string, () => string][] = [
    ['YYYY', () => String(d.getUTCFullYear()).padStart(4, '0')],
    ['MMMM', () => MONTHS_LONG[d.getUTCMonth()] as string],
    ['MMM', () => MONTHS[d.getUTCMonth()] as string],
    ['MM', () => two(d.getUTCMonth() + 1)],
    ['M', () => String(d.getUTCMonth() + 1)],
    ['DD', () => two(d.getUTCDate())],
    ['D', () => String(d.getUTCDate())],
    ['ddd', () => DAYS[d.getUTCDay()] as string],
    ['HH', () => two(d.getUTCHours())],
    ['mm', () => two(d.getUTCMinutes())],
    ['ss', () => two(d.getUTCSeconds())],
  ]
  // A scan, not `/\[([^\]]*)]|YYYY|…/g`: that regex rescans to the end from every `[` of an unclosed run (quadratic).
  // A `[` opens literal text only before the last `]`, so each `]` search succeeds and the scan stays linear.
  const lastClose = pattern.lastIndexOf(']')
  let out = ''
  for (let i = 0; i < pattern.length; ) {
    if (pattern[i] === '[' && i < lastClose) {
      const end = pattern.indexOf(']', i + 1)
      out += pattern.slice(i + 1, end)
      i = end + 1
      continue
    }
    const token = tokens.find(([name]) => pattern.startsWith(name, i))
    if (token) {
      const [name, text] = token
      out += text()
      i += name.length
    } else {
      out += pattern.charAt(i)
      i++
    }
  }
  return out
}

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB']

/** `1536` → `1.5 KB` (1024-based, one decimal under 10). */
export function bytes(n: number): string {
  let v = n
  let u = 0
  while (Math.abs(Math.round(v)) >= 1024 && u < UNITS.length - 1) {
    v /= 1024
    u++
  }
  const text =
    u === 0 || Math.abs(v) >= 10 ? String(Math.round(v)) : String(Math.round(v * 10) / 10)
  return `${text} ${UNITS[u]}`
}
