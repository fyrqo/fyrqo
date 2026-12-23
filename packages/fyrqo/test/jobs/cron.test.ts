// Cron expressions, their next run in a time zone, and the retry backoff: the parity fixture is read by the Rust
// runtime's tests too (crates/fyrqo/tests/jobs.rs), so both runtimes schedule and retry alike.
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  backoffDelay,
  CronError,
  hostCrons,
  job,
  jobsManifest,
  knownZone,
  nextRun,
  offsetIn,
  parseCron,
  SQL,
  zoneOffset,
  zoneTable,
} from '#jobs'

interface Fixture {
  zones: Record<string, number[][]>
  cron: { expression: string; after: string; zone: string | null; next: string | null }[]
  backoff: {
    backoff: 'fixed' | 'linear' | 'exponential'
    minDelay: number
    maxDelay: number
    failures: number
    delay: number
  }[]
  invalid: string[]
  sql: Record<string, string>
}

const fixture: Fixture = JSON.parse(
  readFileSync(join(import.meta.dir, '../../../../crates/fyrqo/tests/fixtures/jobs.json'), 'utf8'),
)
const MINUTE = 60_000

describe('cron (parity fixture)', () => {
  for (const c of fixture.cron)
    test(`${c.expression} after ${c.after}${c.zone ? ` in ${c.zone}` : ''}`, () => {
      const table = c.zone ? fixture.zones[c.zone] : undefined
      const at = table ? offsetIn(table) : undefined
      const next = nextRun(parseCron(c.expression), Date.parse(c.after), at)
      expect(next === undefined ? null : new Date(next).toISOString()).toBe(c.next)
      // The host's own zone data agrees with the table both runtimes read.
      if (c.zone) {
        const live = nextRun(parseCron(c.expression), Date.parse(c.after), zoneOffset(c.zone))
        expect(live).toBe(next)
      }
    })
  for (const expression of fixture.invalid)
    test(`"${expression}" is refused`, () => {
      expect(() => parseCron(expression)).toThrow(CronError)
    })
  test('backoff', () => {
    for (const b of fixture.backoff) expect(backoffDelay(b, b.failures)).toBe(b.delay)
  })
  test('the SQL of the database driver is the fixture’s (the Rust driver uses the same text)', () => {
    const sql: Record<string, string> = { ...SQL }
    expect(sql).toEqual(fixture.sql)
  })
})

/** The local wall clock of `t` in `zone`, as fields, read with Intl: an independent check of `nextRun`. */
function wall(t: number, zone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    weekday: 'short',
  }).formatToParts(new Date(t))
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return {
    key: `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`,
    month: Number(get('month')),
    day: Number(get('day')),
    weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday')),
    hour: Number(get('hour')),
    minute: Number(get('minute')),
  }
}

describe('cron, against a minute by minute scan', () => {
  // A year across both clock changes: every run nextRun gives is later than the last and a matching local minute
  // (read with Intl), or the jump of a clock change; a fixed-time job runs each local time once.
  const zone = 'America/New_York'
  for (const expression of ['30 1 * * *', '0 */3 * * *', '45 2 * * 0', '0 9 1 * *'])
    test(`${expression} in ${zone}`, () => {
      const cron = parseCron(expression)
      const at = zoneOffset(zone)
      let t = Date.parse('2026-01-01T00:00:00Z')
      const end = Date.parse('2027-01-01T00:00:00Z')
      const seen = new Set<string>()
      let runs = 0
      for (let next = nextRun(cron, t, at); next !== undefined && next < end; ) {
        expect(next).toBeGreaterThan(t)
        const w = wall(next, zone)
        const exact =
          cron.minute[w.minute] &&
          cron.hour[w.hour] &&
          cron.month[w.month] &&
          cron.day[w.day] &&
          (cron.weekdayStar || cron.weekday[w.weekday])
        if (!exact) {
          // Only a jump runs a time it skipped: the minute before it is another offset.
          expect(at(next - MINUTE)).toBeLessThan(at(next))
        } else if (!cron.wildcard) {
          expect(seen.has(w.key)).toBe(false)
        }
        seen.add(w.key)
        runs++
        t = next
        next = nextRun(cron, t, at)
      }
      expect(runs).toBeGreaterThan(0)
    })
})

describe('zones', () => {
  test('a table is the zone’s offsets, read back alike', () => {
    const from = Date.parse('2026-01-01T00:00:00Z')
    const table = zoneTable('Europe/London', from, 2)
    const at = offsetIn(table)
    const live = zoneOffset('Europe/London')
    for (let t = from; t < from + 2 * 365 * 86_400_000; t += 3_600_000 * 7)
      expect(at(t)).toBe(live(t))
    expect(zoneTable('UTC', from, 2)).toEqual([[from, 0]])
  })
  test('knownZone', () => {
    expect(knownZone('Europe/Paris')).toBe(true)
    expect(knownZone('Mars/Olympus')).toBe(false)
  })
})

describe('hostCrons', () => {
  const spec = {
    attempts: 3,
    backoff: 'exponential' as const,
    minDelay: 1,
    maxDelay: 1,
    timeout: 1,
    concurrency: 1,
  }

  test('one cron for all schedules: two of them would be two calls in the minutes they share', () => {
    const jobs = {
      a: { ...spec, schedule: '0 2 * * 1' },
      b: { ...spec, schedule: '*/20 14 1 * *' },
      c: { ...spec },
    }
    expect(hostCrons({ jobs })).toEqual(['0,20,40 2,14 * * *'])
    expect(hostCrons({ jobs: { c: jobs.c } })).toEqual([])
  })

  test('a schedule in a time zone needs every hour, at its minutes under each offset', () => {
    expect(
      hostCrons({
        jobs: {
          a: { ...spec, schedule: '0 2 * * 1' },
          b: { ...spec, schedule: '15 9 * * *', timezone: 'Asia/Kolkata' },
        },
        zones: { 'Asia/Kolkata': [[0, 330]] },
      }),
    ).toEqual(['0,45 * * * *'])
  })
})

test('serverless polls cover unscheduled jobs and skipped local times', () => {
  const build = (schedule?: string) =>
    jobsManifest(
      { mail: job({ run() {}, ...(schedule ? { schedule, timezone: 'Europe/Berlin' } : {}) }) },
      Date.UTC(2026, 0, 1),
      () => {},
    )
  expect(hostCrons(build(), true)).toEqual(['* * * * *'])
  expect(hostCrons(build('30 2 * * *'))).toEqual(['0,30 * * * *'])
})
