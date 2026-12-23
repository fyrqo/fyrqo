/**
 * Where jobs run: the runner of a long-lived server (it polls the queue, keeps each job's concurrency, runs the
 * schedules once across instances, and stops gracefully), and the calls hosts with their own scheduler or no long
 * life make instead (`tick` for a host's cron, `drain` in the background of a request).
 */
import { JOBS_CRON_CATCHUP, JOBS_LOCK_TTL, JOBS_POLL } from '#config/defaults'
import type { JobRecord, JobSpec } from '#spec'
import { type Cron, nextRun, type OffsetAt, parseCron, utc } from './cron.ts'
import { isShared } from './queue.ts'
import type { JobsRuntime, RunResult } from './runtime.ts'
import { zoneOffset } from './zone.ts'

/** A scheduled job, ready to compute its ticks. */
export interface Schedule {
  name: string
  cron: Cron
  offsetAt: OffsetAt
}

/** The scheduled jobs of a runtime, their zones read from the host (or `offsets`, the Rust build's tables). */
export function schedules(rt: JobsRuntime): Schedule[] {
  const out: Schedule[] = []
  for (const [name, spec] of Object.entries(rt.specs)) {
    if (spec.schedule === undefined) continue
    out.push({
      name,
      cron: parseCron(spec.schedule),
      offsetAt: spec.timezone ? zoneOffset(spec.timezone) : utc,
    })
  }
  return out
}

/**
 * Queues the run of `name` for the schedule's `tick` (ms), unless another instance did: the queue's lock on
 * `<name>@<tick>` lets one through. True when this call queued it.
 */
export async function enqueueTick(
  rt: JobsRuntime,
  name: string,
  tick: number,
  now: number,
): Promise<boolean> {
  const key = `${name}@${tick}`
  const until = tick + JOBS_LOCK_TTL
  if (!(await rt.queue.lock(key, now, until))) return false
  const job: JobRecord = { id: crypto.randomUUID(), name, attempts: 0, runAt: tick, createdAt: now }
  try {
    await rt.queue.push(job)
  } catch (e) {
    await rt.queue.unlock?.(key, until)
    throw e
  }
  rt.log({ event: 'queued', name, id: job.id, attempt: 0, runAt: tick })
  return true
}

/** What failed, each text once, with its name: a refused connection has no message on Node. */
const distinct = (failures: readonly unknown[]): Map<string, unknown> =>
  new Map(failures.map((e) => [String(e), e]))

/** Throws what failed while the rest went on, if anything did. */
export function throwFailures(failures: readonly unknown[]): void {
  const each = distinct(failures)
  if (each.size > 1) throw new AggregateError(each.values(), [...each.keys()].join('\n'))
  for (const e of each.values()) throw e
}

const MINUTE = 60_000

/**
 * A host's cron fired at `time`: queues the schedules that are due. Returns how many. Where all instances share the
 * queue's locks, this makes up the latest run missed in the last hour. Otherwise only the minute of the call counts:
 * nothing here can tell a missed run from one that another instance made. A queue that fails for one schedule does not
 * keep the others from their run: its error is thrown after them.
 */
export async function tick(rt: JobsRuntime, time: number): Promise<number> {
  const minute = Math.floor(time / MINUTE) * MINUTE
  const lookback = isShared(rt.queue) ? JOBS_CRON_CATCHUP : 1
  let queued = 0
  const failures: unknown[] = []
  for (const s of schedules(rt)) {
    const due = nextRun(s.cron, minute - lookback * MINUTE, s.offsetAt)
    if (due === undefined || due > minute) continue
    try {
      if (await enqueueTick(rt, s.name, latestDue(s, due, minute), time)) queued++
    } catch (e) {
      failures.push(e)
    }
  }
  throwFailures(failures)
  return queued
}

/** Says what the queue refused to note of `job`. */
export const refused =
  (job: JobRecord) =>
  (e: unknown): undefined => {
    console.error(`[fyrqo] job ${job.name}: the queue failed:`, e)
  }

/** Runs a claimed job. What the queue refuses to note of it is said: the job then runs again after its lease. */
const runOf = (
  rt: JobsRuntime,
  job: JobRecord,
  platform: unknown,
): Promise<RunResult | undefined> => rt.run(job, platform).catch(refused(job))

/**
 * Runs every due job, each job's `concurrency` at a time, until none is left (passes are bounded): where no runner
 * lives (serverless hosts), after a send and a host's cron. Returns the runs it made, in the order they were claimed.
 * A queue that fails for one job does not keep the others from running: its error is thrown after them.
 */
export async function drain(
  rt: JobsRuntime,
  platform: unknown,
  passes = 100,
): Promise<RunResult[]> {
  const ran: RunResult[] = []
  const failures: unknown[] = []
  for (let pass = 0; pass < passes; pass++) {
    const now = Date.now()
    const runs: Promise<RunResult | undefined>[] = []
    for (const [name, spec] of Object.entries(rt.specs))
      try {
        const jobs = await rt.queue.claim(name, spec.concurrency, now, rt.leaseUntil(name, now))
        for (const job of jobs) runs.push(runOf(rt, job, platform))
      } catch (e) {
        failures.push(e)
      }
    if (runs.length === 0) break
    for (const r of await Promise.all(runs)) if (r) ran.push(r)
  }
  throwFailures(failures)
  return ran
}

/**
 * Runs claimed jobs that a host brings (Cloudflare's queue), each job's `concurrency` at a time. The answer: those not
 * started, because their `timeout` could end after `until`. The first ones of each job always start.
 */
export async function runAll(
  rt: JobsRuntime,
  jobs: readonly JobRecord[],
  platform: unknown,
  until: number,
): Promise<JobRecord[]> {
  const byName = new Map<string, JobRecord[]>()
  for (const job of jobs) byName.set(job.name, [...(byName.get(job.name) ?? []), job])
  const lane = async (waiting: JobRecord[], lastStart: number): Promise<void> => {
    do {
      const job = waiting.shift()
      if (!job) return
      await runOf(rt, job, platform)
    } while (Date.now() <= lastStart)
  }
  const lanes = [...byName].flatMap(([name, waiting]) => {
    const { concurrency = 1, timeout = 0 } = rt.specs[name] ?? {}
    const length = Math.min(concurrency, waiting.length)
    return Array.from({ length }, () => lane(waiting, until - timeout))
  })
  await Promise.all(lanes)
  return [...byName.values()].flat()
}

/**
 * What a runner would have done between `since` and `now`, done at once (`runJobs()` of `fyrqo/test`): each schedule
 * with a tick in that time queues its latest one (missed ticks run once, as the runner makes them up), then every due
 * job runs, as `drain` runs them. The runs, in order.
 */
export async function runDue(
  rt: JobsRuntime,
  platform: unknown,
  since: number,
  now: number,
): Promise<RunResult[]> {
  for (const s of schedules(rt)) {
    const due = nextRun(s.cron, since, s.offsetAt)
    if (due !== undefined && due <= now) await enqueueTick(rt, s.name, latestDue(s, due, now), now)
  }
  return drain(rt, platform)
}

/** A running runner. */
export interface Runner {
  /** Looks for due jobs now (after a send in this process). */
  wake(): void
  /** Stops taking jobs; running ones get `grace` ms to finish, then go back to the queue. */
  stop(grace: number): Promise<void>
}

/** Ticks missed while the process was away run once: the latest due at `now`, from the first missed `due`. */
function latestDue(s: Schedule, due: number, now: number): number {
  let last = due
  for (let k = nextRun(s.cron, last, s.offsetAt); k !== undefined && k <= now; ) {
    last = k
    k = nextRun(s.cron, last, s.offsetAt)
  }
  return last
}

/** Starts polling the queue and running the schedules. */
export function startRunner(
  rt: JobsRuntime,
  options: { platform: unknown; poll?: number | undefined },
): Runner {
  const poll = options.poll ?? JOBS_POLL
  const scheduled = schedules(rt)
  const started = Date.now()
  const next = new Map<string, number | undefined>(
    scheduled.map((s) => [s.name, nextRun(s.cron, started, s.offsetAt)]),
  )
  /** Each run, also two of one job: a queue may give a job twice. */
  const running = new Set<{ job: JobRecord; done: Promise<unknown> }>()
  const busy = new Map<string, number>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let cycling = false
  let again = false
  let stopping = false
  /** What failed in the last cycle, if anything: said once until it changes (a database that is down fails every poll). */
  let failing: string | undefined

  const start = (job: JobRecord): void => {
    busy.set(job.name, (busy.get(job.name) ?? 0) + 1)
    const run = {
      job,
      done: runOf(rt, job, options.platform).finally(() => {
        busy.set(job.name, (busy.get(job.name) ?? 1) - 1)
        running.delete(run)
        if (!stopping) wake()
      }),
    }
    running.add(run)
  }

  const schedule = async (s: Schedule, now: number): Promise<void> => {
    const due = next.get(s.name)
    if (due === undefined || due > now) return
    await enqueueTick(rt, s.name, latestDue(s, due, now), now)
    next.set(s.name, nextRun(s.cron, now, s.offsetAt))
  }

  const claim = async (name: string, spec: JobSpec, now: number): Promise<void> => {
    const free = spec.concurrency - (busy.get(name) ?? 0)
    if (free <= 0) return
    const jobs = await rt.queue.claim(name, free, now, rt.leaseUntil(name, now))
    for (const job of jobs) {
      if (stopping) await rt.queue.release([job])
      else start(job)
    }
  }

  const tell = (failures: readonly unknown[]): void => {
    const each = distinct(failures)
    const all = failures.length > 0 ? [...each.keys()].join('\n') : undefined
    if (all !== failing)
      for (const e of each.values()) console.error('[fyrqo] jobs: the queue failed:', e)
    failing = all
  }

  const arm = (): void => {
    if (stopping) return
    const now = Date.now()
    let wait = poll
    if (failing === undefined)
      for (const t of next.values()) if (t !== undefined) wait = Math.min(wait, t - now)
    clearTimeout(timer)
    timer = setTimeout(() => void cycle(), Math.max(0, wait))
  }

  const cycle = async (): Promise<void> => {
    if (stopping) return
    if (cycling) {
      again = true
      return
    }
    cycling = true
    const now = Date.now()
    // Each on its own: a queue that fails for one job does not keep the others from running.
    const failures: unknown[] = []
    const failed = (e: unknown): void => void failures.push(e)
    for (const s of scheduled) await schedule(s, now).catch(failed)
    for (const [name, spec] of Object.entries(rt.specs)) await claim(name, spec, now).catch(failed)
    cycling = false
    tell(failures)
    if (again) {
      again = false
      return cycle()
    }
    arm()
  }

  const wake = (): void => {
    if (stopping) return
    clearTimeout(timer)
    timer = setTimeout(() => void cycle(), 0)
  }

  rt.onSend(() => wake())
  wake()
  return {
    wake,
    async stop(grace) {
      stopping = true
      clearTimeout(timer)
      rt.onSend(undefined)
      let waited: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        Promise.all([...running].map((r) => r.done)),
        new Promise((resolve) => {
          waited = setTimeout(resolve, grace)
        }),
      ])
      clearTimeout(waited)
      // What is still running goes back to the queue: another worker runs it (it may run twice, as at least once allows).
      const left = [...new Map([...running].map((r) => [r.job.id, r.job])).values()]
      if (left.length > 0) await rt.queue.release(left)
    },
  }
}
