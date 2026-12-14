/**
 * Time zone offsets for schedules. The TypeScript runtime reads them from `Intl` (the host's time zone database);
 * the Rust runtime has none, so the build writes each zone's offsets for the years ahead (`jobs.json`), and both
 * read a table the same way (`offsetIn`).
 */
import type { OffsetAt } from './cron.ts'

const formats = new Map<string, Intl.DateTimeFormat>()

/** Whether the host knows `zone` (an IANA name such as `Europe/London`). */
export function knownZone(zone: string): boolean {
  try {
    format(zone)
    return true
  } catch {
    return false
  }
}

function format(zone: string): Intl.DateTimeFormat {
  let f = formats.get(zone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    })
    formats.set(zone, f)
  }
  return f
}

/** The offset of `zone` from UTC at `time`, in whole minutes, from the host's time zone database. */
export function zoneOffset(zone: string): OffsetAt {
  const f = format(zone)
  return (time) => {
    const parts: Record<string, number> = {}
    for (const p of f.formatToParts(time)) if (p.type !== 'literal') parts[p.type] = Number(p.value)
    const wall = Date.UTC(
      parts.year ?? 1970,
      (parts.month ?? 1) - 1,
      parts.day ?? 1,
      parts.hour ?? 0,
      parts.minute ?? 0,
      parts.second ?? 0,
    )
    return Math.round((wall - Math.floor(time / 1000) * 1000) / 60_000)
  }
}

const DAY = 86_400_000

/**
 * `[[from, offset], …]`: the offset of `zone` (minutes) from each instant on, from `from` for `years` years, found
 * day by day and then to the minute. What `jobs.json` carries for the Rust runtime.
 */
export function zoneTable(zone: string, from: number, years: number): [number, number][] {
  const at = zoneOffset(zone)
  const start = Math.floor(from / 60_000) * 60_000
  const table: [number, number][] = [[start, at(start)]]
  const end = start + years * 365.25 * DAY
  let last = at(start)
  for (let t = start + DAY; t <= end; t += DAY) {
    const off = at(t)
    if (off === last) continue
    // The change is in the day before `t`: the first minute with the new offset.
    let lo = t - DAY
    let hi = t
    while (hi - lo > 60_000) {
      const mid = lo + Math.floor((hi - lo) / 120_000) * 60_000
      if (at(mid) === last) lo = mid
      else hi = mid
    }
    table.push([hi, off])
    last = off
  }
  return table
}

/** The offset a table gives at `time`: its last entry at or before it (the first entry's before the table). */
export function offsetIn(table: readonly (readonly number[])[]): OffsetAt {
  return (time) => {
    let off = table[0]?.[1] ?? 0
    for (const [from = 0, offset = 0] of table) {
      if (from > time) break
      off = offset
    }
    return off
  }
}
