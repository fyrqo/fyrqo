/**
 * What the build and the adapters read of an app's jobs (RFC 0023): the built server's job modules, their options
 * resolved with each zone's offsets (`jobs.json`), and the crons that call Fyrqo's tick on hosts with a scheduler.
 */
import { JOBS_ZONE_YEARS } from '#config/defaults-jobs'
import type { JobSpec, JobsManifest } from '#spec'
import { parseCron } from './cron.ts'
import { isJob, type Job, resolveJob } from './job.ts'
import { zoneTable } from './zone.ts'

/** The built server's jobs (its `jobs` export), each checked to be a `job()`. */
export async function builtJobs(serverEntry: string): Promise<Record<string, Job>> {
  const mod: { jobs?: Record<string, unknown> } = await import(`${serverEntry}?jobs=${Date.now()}`)
  const out: Record<string, Job> = {}
  for (const [name, value] of Object.entries(mod.jobs ?? {})) {
    if (!isJob(value))
      throw new Error(
        `src/jobs/${name}.ts: its default export must be a job: export default job({ run(ctx, payload) { … } }) (from 'fyrqo/jobs')`,
      )
    out[name] = value
  }
  return out
}

/** `jobs` without their schedules, which another app of the project runs: these run when they are sent. */
export function unscheduled(jobs: Record<string, Job>): Record<string, Job> {
  const sent = ({ schedule: _schedule, timezone: _timezone, ...rest }: Job): Job => rest
  // A module without a job is told where the build reads them.
  return Object.fromEntries(
    Object.entries(jobs).map(([name, def]) => [name, isJob(def) ? sent(def) : def]),
  )
}

/** Each job's options, resolved (warnings said once, at build time), with each scheduled zone's offsets. */
export function jobsManifest(
  jobs: Record<string, Job>,
  now: number,
  warn: (m: string) => void,
): JobsManifest {
  const specs: Record<string, JobSpec> = {}
  const zones: Record<string, number[][]> = {}
  for (const [name, job] of Object.entries(jobs)) {
    const spec = resolveJob(name, job, warn)
    specs[name] = spec
    if (spec.schedule !== undefined && spec.timezone !== undefined && !zones[spec.timezone])
      zones[spec.timezone] = zoneTable(spec.timezone, now, JOBS_ZONE_YEARS)
  }
  return { jobs: specs, zones }
}

/** A cron field from the values it allows: `*` when it allows all of them. */
const field = (allowed: boolean[]): string => {
  const on = allowed.flatMap((v, i) => (v ? [i] : []))
  return on.length === allowed.length ? '*' : on.join(',')
}

/** Turns on in `all` what is on in `more`. */
const include = (all: boolean[], more: readonly boolean[]): void =>
  more.forEach((on, i) => {
    if (on) all[i] = true
  })

/**
 * The cron a host with its own scheduler runs (Cloudflare's triggers, Vercel's crons), which calls Fyrqo's tick; none
 * without schedules. It is one for all of them: two crons in one minute are two calls, which can reach two instances,
 * and each would queue what is due. It has the schedules' minutes and hours in numbers, and leaves the rest to the
 * tick, which keeps the whole schedule. A zoned one runs every hour, at its minutes in UTC under each of the zone's
 * offsets (India's is half an hour). Plain numbers read the same on every host (Cloudflare numbers the days of the week
 * from 1).
 */
export function hostCrons(manifest: JobsManifest, pollQueue = false): string[] {
  if (pollQueue && Object.keys(manifest.jobs ?? {}).length) return ['* * * * *']
  const minutes: boolean[] = new Array(60).fill(false)
  const hours: boolean[] = new Array(24).fill(false)
  for (const spec of Object.values(manifest.jobs ?? {})) {
    if (spec.schedule === undefined) continue
    const cron = parseCron(spec.schedule)
    const table = spec.timezone === undefined ? undefined : manifest.zones?.[spec.timezone]
    if (!table) {
      include(minutes, cron.minute)
      include(hours, cron.hour)
      continue
    }
    hours.fill(true)
    const offsets = new Set(table.map(([, offset = 0]) => offset))
    cron.minute.forEach((on, m) => {
      if (on) for (const off of offsets) minutes[(((m - off) % 60) + 60) % 60] = true
    })
    // A skipped wall-clock time moves to the first minute after a forward offset change.
    for (const [i, [at = 0, offset = 0]] of table.entries()) {
      const previous = table[i - 1]?.[1]
      if (previous !== undefined && offset > previous) minutes[new Date(at).getUTCMinutes()] = true
    }
  }
  return hours.includes(true) ? [`${field(minutes)} ${field(hours)} * * *`] : []
}
