/**
 * The ECMAScript date-time string format (ECMA-262, Date Time String Format), as compiled code reads it in
 * `new Date(text)`. The Rust runtime (`fyrqo::js::date_iso`) implements the same grammar, and
 * `crates/fyrqo/tests/fixtures/dates.json` (`scripts/gen-date-fixtures.ts`) checks both against the JavaScript
 * engine. Text outside it is read by each engine its own way, so neither build guesses at it.
 */
export type IsoDate =
  /** A time in UTC milliseconds; `NaN` for a field out of range (`2026-13-01`) or a time past a Date's range. */
  | { kind: 'time'; time: number }
  /** A date-time without an offset: JavaScript reads it in the local time zone, which the Rust runtime does not know. */
  | { kind: 'local' }
  /** Not in the format. */
  | { kind: 'format' }

// YYYY or ±YYYYYY, then -MM and -DD, then THH:mm, :ss and .sss (any number of digits), then Z or ±HH:mm.
const ISO =
  /^(?:([+-])(\d{6})|(\d{4}))(?:-(\d{2})(?:-(\d{2}))?)?(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(?:(Z)|([+-])(\d{2}):(\d{2}))?)?$/

/** The largest distance from the epoch a Date holds (TimeClip): 100,000,000 days. */
const MAX_TIME = 8.64e15

/** Days from 1970-01-01 to a proleptic Gregorian date; a day past the month's end rolls over, as `Date` does. */
function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year
  const era = Math.floor(y / 400)
  const yoe = y - era * 400
  const doy = Math.floor((153 * ((month + 9) % 12) + 2) / 5) + day - 1
  return era * 146_097 + yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy - 719_468
}

/** How `new Date(text)` reads `text` in compiled code. */
export function readIsoDate(text: string): IsoDate {
  const m = ISO.exec(text)
  if (!m) return { kind: 'format' }
  const [
    ,
    sign,
    wide,
    short,
    mo = '01',
    d = '01',
    h,
    mi = '00',
    s = '00',
    frac = '',
    z,
    zs,
    zh,
    zm,
  ] = m
  const year = sign ? (sign === '-' ? -1 : 1) * Number(wide) : Number(short)
  const month = Number(mo)
  const day = Number(d)
  const hour = Number(h ?? 0)
  const minute = Number(mi)
  const second = Number(s)
  const ms = Number(frac.slice(0, 3).padEnd(3, '0'))
  const offset = zs ? (zs === '-' ? -1 : 1) * (Number(zh) * 60 + Number(zm)) : 0
  const valid =
    !(sign === '-' && Number(wide) === 0) &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= 31 &&
    minute <= 59 &&
    second <= 59 &&
    (hour < 24 || (hour === 24 && minute === 0 && second === 0 && ms === 0)) &&
    Number(zh ?? 0) <= 23 &&
    Number(zm ?? 0) <= 59
  if (!valid) return { kind: 'time', time: Number.NaN }
  if (h !== undefined && !z && !zs) return { kind: 'local' }
  const time =
    daysFromCivil(year, month, day) * 86_400_000 +
    ((hour * 60 + minute - offset) * 60 + second) * 1000 +
    ms
  return { kind: 'time', time: Math.abs(time) > MAX_TIME ? Number.NaN : time }
}
