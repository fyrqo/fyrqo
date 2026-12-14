/**
 * Cron expressions (`0 2 * * *`, `@daily`) and their next run in a time zone, the same on both runtimes
 * (`crates/fyrqo/src/jobs/cron.rs`): five fields (minute, hour, day of month, month, day of week), lists, ranges,
 * steps, month and day names, `7` for Sunday, and Vixie cron's rule that a restricted day of month and day of week
 * match either. Clock changes follow Vixie cron too: a job at fixed times (neither its minute nor its hour field
 * starts with `*`) whose local time the clock skips (spring forward) runs right after the jump, and one whose local
 * time the clock repeats (fall back) runs the first time only; the others run on every real minute they match.
 */

/** A parsed expression: the values each field allows. */
export interface Cron {
  minute: boolean[]
  hour: boolean[]
  day: boolean[]
  month: boolean[]
  weekday: boolean[]
  /** The day-of-month field starts with `*`: only the day of week restricts the day. */
  dayStar: boolean
  /** The day-of-week field starts with `*`. */
  weekdayStar: boolean
  /** The minute or the hour field starts with `*` (every 15 minutes, `@hourly`): it runs on real time when clocks change. */
  wildcard: boolean
}

/** An expression that isn't one; the message says which field and why. */
export class CronError extends Error {
  override name = 'CronError'
}

const ALIASES: Record<string, string> = {
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
  '@monthly': '0 0 1 * *',
  '@weekly': '0 0 * * 0',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@hourly': '0 * * * *',
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

interface Field {
  name: string
  min: number
  max: number
  names?: string[]
  /** The first name's value (`jan` is 1, `sun` is 0). */
  base?: number
}

const MINUTES: Field = { name: 'minute', min: 0, max: 59 }
const HOURS: Field = { name: 'hour', min: 0, max: 23 }
const DATES: Field = { name: 'day of month', min: 1, max: 31 }
const MONTH: Field = { name: 'month', min: 1, max: 12, names: MONTHS, base: 1 }
// 7 is Sunday too: folded into 0 below.
const WEEKDAY: Field = { name: 'day of week', min: 0, max: 7, names: DAYS, base: 0 }

function value(text: string, field: Field): number {
  const named = field.names?.indexOf(text.toLowerCase()) ?? -1
  if (named >= 0) return named + (field.base ?? 0)
  if (!/^\d+$/.test(text)) throw new CronError(`${field.name}: "${text}" is not a number`)
  const n = Number(text)
  if (n < field.min || n > field.max)
    throw new CronError(`${field.name}: ${n} is outside ${field.min}-${field.max}`)
  return n
}

function parseField(text: string, field: Field): boolean[] {
  const out: boolean[] = new Array(field.max + 1).fill(false)
  for (const item of text.split(',')) {
    const [range = '', stepText, extra] = item.split('/')
    if (extra !== undefined || range === '') throw new CronError(`${field.name}: "${item}"`)
    const step = stepText === undefined ? 1 : Number(stepText)
    if (!Number.isInteger(step) || step < 1 || !/^\d+$/.test(stepText ?? '1'))
      throw new CronError(`${field.name}: step "${stepText}" is not a whole number from 1`)
    let lo: number
    let hi: number
    if (range === '*') {
      lo = field.min
      hi = field.max
    } else if (range.includes('-')) {
      const [a = '', b = ''] = range.split('-')
      lo = value(a, field)
      hi = value(b, field)
      if (hi < lo) throw new CronError(`${field.name}: ${range} runs backwards`)
    } else {
      lo = value(range, field)
      // `5/15` is `5-max/15`.
      hi = stepText === undefined ? lo : field.max
    }
    for (let v = lo; v <= hi; v += step) out[v] = true
  }
  return out
}

/** Parses a cron expression; throws `CronError` naming the field. */
export function parseCron(expression: string): Cron {
  const text = ALIASES[expression.trim().toLowerCase()] ?? expression.trim()
  const parts = text.split(/\s+/)
  if (parts.length !== 5)
    throw new CronError(
      `"${expression}" has ${parts.length} fields; a cron expression has five (minute hour day month weekday)`,
    )
  const [minuteText = '', hourText = '', dayText = '', monthText = '', weekdayText = ''] = parts
  const weekday = parseField(weekdayText, WEEKDAY)
  // Sunday is 0 and 7.
  if (weekday[7]) weekday[0] = true
  weekday.length = 7
  return {
    minute: parseField(minuteText, MINUTES),
    hour: parseField(hourText, HOURS),
    day: parseField(dayText, DATES),
    month: parseField(monthText, MONTH),
    weekday,
    dayStar: dayText.startsWith('*'),
    weekdayStar: weekdayText.startsWith('*'),
    wildcard: minuteText.startsWith('*') || hourText.startsWith('*'),
  }
}

/** Whether a local date matches the expression's day fields. */
function dayMatches(cron: Cron, day: number, weekday: number): boolean {
  if (cron.dayStar && cron.weekdayStar) return true
  if (cron.dayStar) return cron.weekday[weekday] === true
  if (cron.weekdayStar) return cron.day[day] === true
  return cron.day[day] === true || cron.weekday[weekday] === true
}

/** The first allowed value above `from` in `set`, or -1. */
function nextIn(set: boolean[], from: number): number {
  for (let v = from + 1; v < set.length; v++) if (set[v]) return v
  return -1
}

const MINUTE = 60_000
const DAY = 86_400_000
/** Steps a search may take: a schedule that never matches (`0 0 30 2 *`) has no next run. */
const STEPS = 100_000

/** The UTC offset in minutes at an instant (ms), of the schedule's time zone. */
export type OffsetAt = (time: number) => number

/** UTC: no offset. */
export const utc: OffsetAt = () => 0

/**
 * The first minute strictly after `after` (ms since the epoch) the expression matches, its fields read on the wall
 * clock `offsetAt` gives; `undefined` when none comes within the search's reach.
 */
export function nextRun(cron: Cron, after: number, offsetAt: OffsetAt = utc): number | undefined {
  let t = (Math.floor(after / MINUTE) + 1) * MINUTE
  for (let i = 0; i < STEPS; i++) {
    const off = offsetAt(t)
    if (!cron.wildcard && skipped(cron, t, off, offsetAt)) return t
    const local = new Date(t + off * MINUTE)
    const h = local.getUTCHours()
    const m = local.getUTCMinutes()
    // Jumps to a later local time `minutes` ahead, when the offset there is the same; else to the next local hour,
    // where the search goes on.
    const ahead = (minutes: number): number => {
      const target = t + minutes * MINUTE
      return offsetAt(target) === off ? target : t + (60 - m) * MINUTE
    }
    if (
      !cron.month[local.getUTCMonth() + 1] ||
      !dayMatches(cron, local.getUTCDate(), local.getUTCDay())
    ) {
      t = ahead((24 - h) * 60 - m)
      continue
    }
    if (!cron.hour[h]) {
      const next = nextIn(cron.hour, h)
      t = ahead(next < 0 ? (24 - h) * 60 - m : (next - h) * 60 - m)
      continue
    }
    if (!cron.minute[m]) {
      const next = nextIn(cron.minute, m)
      t = next < 0 ? t + (60 - m) * MINUTE : t + (next - m) * MINUTE
      continue
    }
    if (!cron.wildcard && repeated(t, off, offsetAt)) {
      t += MINUTE
      continue
    }
    return t
  }
  return undefined
}

/** Whether a local wall time (ms, read as UTC) matches every field. */
function matches(cron: Cron, wall: number): boolean {
  const local = new Date(wall)
  return (
    cron.month[local.getUTCMonth() + 1] === true &&
    dayMatches(cron, local.getUTCDate(), local.getUTCDay()) &&
    cron.hour[local.getUTCHours()] === true &&
    cron.minute[local.getUTCMinutes()] === true
  )
}

/** Whether the clock jumped forward at `t` over a local time the expression matches: it runs at `t` instead. */
function skipped(cron: Cron, t: number, off: number, offsetAt: OffsetAt): boolean {
  const before = offsetAt(t - MINUTE)
  for (let k = before; k < off; k++) if (matches(cron, t + k * MINUTE)) return true
  return false
}

/** Whether this local time already happened earlier (the hour a clock goes back): it runs the first time only. */
function repeated(t: number, off: number, offsetAt: OffsetAt): boolean {
  const before = offsetAt(t - DAY)
  if (before <= off) return false
  const earlier = t + (off - before) * MINUTE
  return offsetAt(earlier) === before
}
