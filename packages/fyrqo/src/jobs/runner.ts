/**
 * Where jobs run: the runner of a long-lived server (it polls the queue, keeps each job's concurrency, runs the
 * schedules once across instances, and stops gracefully), and the calls hosts with their own scheduler or no long
 * life make instead (`tick` for a host's cron, `drain` in the background of a request).
 */
import { JOBS_CRON_CATCHUP, JOBS_LOCK_TTL, JOBS_POLL } from '#config/defaults'
import type { JobRecord } from '#spec'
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

const MINUTE = 60_000

/**
 * A host's cron fired at `time`: queues the schedules that are due. Returns how many. Where all instances share the
 * queue's locks, this makes up the latest run missed in the last hour. Otherwise only the minute of the call counts:
 * nothing here can tell a missed run from one that another instance made.
 */
export async function tick(rt: JobsRuntime, time: number): Promise<number> {
  const minute = Math.floor(time / MINUTE) * MINUTE
  const lookback = isShared(rt.queue) ? JOBS_CRON_CATCHUP : 1
  let queued = 0
  for (const s of schedules(rt)) {
    const due = nextRun(s.cron, minute - lookback * MINUTE, s.offsetAt)
    if (
      due !== undefined &&
      due <= minute &&
      (await enqueueTick(rt, s.name, latestDue(s, due, minute), time))
    )
      queued++
  }
  return queued
}

/**
 * Runs every due job, each job's `concurrency` at a time, until none is left (passes are bounded): where no runner
 * lives (serverless hosts), after a send and a host's cron. Returns the runs it made, in the order they were claimed.
 */
export async function drain(
  rt: JobsRuntime,
  platform: unknown,
  passes = 100,
): Promise<RunResult[]> {
  const ran: RunResult[] = []
  for (let pass = 0; pass < passes; pass++) {
    const now = Date.now()
    const runs: Promise<RunResult>[] = []
    for (const [name, spec] of Object.entries(rt.specs))
      for (const job of await rt.queue.claim(name, spec.concurrency, now, rt.leaseUntil(name, now)))
        runs.push(rt.run(job, platform))
    if (runs.length === 0) break
    for (const r of await Promise.allSettled(runs)) if (r.status === 'fulfilled') ran.push(r.value)
  }
  return ran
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
  const running = new Map<string, { job: JobRecord; done: Promise<unknown> }>()
  const busy = new Map<string, number>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let cycling = false
  let again = false
  let stopping = false
  /** The last failure of a cycle, said once until it changes (a database that is down fails every poll). */
  let lastError = ''

  const start = (job: JobRecord): void => {
    busy.set(job.name, (busy.get(job.name) ?? 0) + 1)
    const done = rt
      .run(job, options.platform)
      .catch((e) => console.error(`[fyrqo] job ${job.name}: the queue failed:`, e))
      .finally(() => {
        busy.set(job.name, (busy.get(job.name) ?? 1) - 1)
        running.delete(job.id)
        if (!stopping) wake()
      })
    running.set(job.id, { job, done })
  }

  const schedule = async (now: number): Promise<void> => {
    for (const s of scheduled) {
      const due = next.get(s.name)
      if (due === undefined || due > now) continue
      await enqueueTick(rt, s.name, latestDue(s, due, now), now)
      next.set(s.name, nextRun(s.cron, now, s.offsetAt))
    }
  }

  const claim = async (now: number): Promise<void> => {
    for (const [name, spec] of Object.entries(rt.specs)) {
      const free = spec.concurrency - (busy.get(name) ?? 0)
      if (free <= 0) continue
      const jobs = await rt.queue.claim(name, free, now, rt.leaseUntil(name, now))
      for (const job of jobs) {
        if (stopping) await rt.queue.release([job])
        else start(job)
      }
    }
  }

  const arm = (): void => {
    if (stopping) return
    const now = Date.now()
    let wait = poll
    if (!lastError)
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
    try {
      const now = Date.now()
      await schedule(now)
      await claim(now)
      lastError = ''
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      if (message !== lastError) console.error('[fyrqo] jobs: the queue failed:', e)
      lastError = message
    } finally {
      cycling = false
    }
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
        Promise.allSettled([...running.values()].map((r) => r.done)),
        new Promise((resolve) => {
          waited = setTimeout(resolve, grace)
        }),
      ])
      clearTimeout(waited)
      // What is still running goes back to the queue: another worker runs it (it may run twice, as at least once allows).
      const left = [...running.values()].map((r) => r.job)
      if (left.length > 0) await rt.queue.release(left)
    },
  }
}
