/**
 * Where jobs run: the runner of a long-lived server (it polls the queue, keeps each job's concurrency, runs the
 * schedules once across instances, and stops gracefully), and the calls hosts with their own scheduler or no long
 * life make instead (`tick` for a host's cron, `drain` in the background of a request).
 */
import { JOBS_POLL } from '#config/defaults'
import {
  JOBS_CRON_CATCHUP,
  JOBS_LOCK_TTL,
  JOBS_SCHEDULE_KEY,
  JOBS_SCHEDULE_TTL,
  JOBS_UNKNOWN_EVERY,
  JOBS_UNKNOWN_KEPT,
} from '#config/defaults-jobs'
import type { JobRecord, JobSpec } from '#spec'
import { type Cron, nextRun, type OffsetAt, parseCron, utc } from './cron.ts'
import { atMost, Questions } from './questions.ts'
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

/** What the runner knows of a tick. */
interface TickNotes {
  /** Tells the locks of this runner from those of other instances (ms added to their time). */
  mark: number
  /** The queue has failed at this schedule. A lock may be left of it, taken for a job that is not there. */
  again: boolean
  /** It was due before the runner started. */
  missed: boolean
}

/**
 * Queues the run of `s` for its `tick` (ms), unless another instance did: the queue's lock on `<name>@<tick>` lets one
 * through. One is left out while the last one waits or runs, unless the job says `overlap`. True when this call queued
 * it.
 */
export async function enqueueTick(
  rt: JobsRuntime,
  s: Schedule,
  tick: number,
  now: number,
  notes?: TickNotes,
): Promise<boolean> {
  const { name } = s
  const key = `${name}@${tick}`
  const until = (nextRun(s.cron, tick, s.offsetAt) ?? tick) + JOBS_LOCK_TTL + (notes?.mark ?? 0)
  if (notes?.again) await rt.queue.unlock?.(key, until)
  if (!(await rt.queue.lock(key, now, until))) return false
  if (notes) {
    // Whoever comes first with a schedule gets this lock: it is new, or has changed, and has missed nothing yet.
    const { schedule = '', timezone = 'UTC' } = rt.specs[name] ?? {}
    const seen = `${name}@${schedule} ${timezone}`
    const isNew = await rt.queue.lock(seen, now, now + JOBS_SCHEDULE_TTL)
    if (notes.missed && isNew) return false
  }
  const job: JobRecord = { id: crypto.randomUUID(), name, attempts: 0, runAt: tick, createdAt: now }
  // On Cloudflare Queues a key lasts a day when its message is lost, and that would be a day without a run.
  if (!rt.specs[name]?.overlap && rt.driver !== 'cloudflare-queues') job.key = JOBS_SCHEDULE_KEY
  let id: string
  try {
    id = await rt.queue.push(job)
  } catch (e) {
    await rt.queue.unlock?.(key, until)
    throw e
  }
  if (id !== job.id) {
    rt.log({ event: 'skipped', name, id, attempt: 0 })
    return false
  }
  if (notes?.missed)
    console.warn(
      `[fyrqo] job ${name}: no server ran it at ${new Date(tick).toISOString()}, so it runs now`,
    )
  rt.log({ event: 'queued', name, id, attempt: 0, runAt: tick })
  return true
}

/** Throws what failed while the rest went on, if anything did. */
export function throwFailures(failures: readonly unknown[]): void {
  // Each text once, with its name: a refused connection has no message on Node.
  const each = new Map(failures.map((e) => [String(e), e]))
  if (each.size > 1) throw new AggregateError(each.values(), [...each.keys()].join('\n'))
  for (const e of each.values()) throw e
}

const MINUTE = 60_000
const DAY = 1440 * MINUTE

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
      if (await enqueueTick(rt, s, latestDue(s, due, minute), time)) queued++
    } catch (e) {
      failures.push(e)
    }
  }
  throwFailures(failures)
  return queued
}

/** Due jobs that this build does not have: their names, how many, and those that have waited for long enough. */
interface Unknown {
  names: { name: string; jobs: number }[]
  overdue: JobRecord[]
}

/** How many of them are taken at once. */
const UNKNOWN_BATCH = 100

/**
 * Looks for due jobs under names that this build does not have: renamed, or removed, since they were sent. They wait,
 * as another build may still run them (a deployment that goes on, or is taken back), but not for good.
 */
async function unknownJobs(rt: JobsRuntime): Promise<Unknown> {
  const now = Date.now()
  const all = (await rt.queue.names?.(now)) ?? []
  const names = all.filter(({ name }) => !Object.hasOwn(rt.specs, name))
  const overdue: JobRecord[] = []
  for (const { name } of names) {
    const before = now - JOBS_UNKNOWN_KEPT
    const until = rt.leaseUntil(name, now)
    overdue.push(...(await rt.queue.claim(name, UNKNOWN_BATCH, before, until)))
  }
  return { names, overdue }
}

const tellUnknown = ({ name, jobs }: Unknown['names'][number]): void =>
  console.warn(
    `[fyrqo] jobs: ${jobs} due under the name "${name}", which this build does not have: they wait for one that does, and become dead letters ${JOBS_UNKNOWN_KEPT / DAY} days after their time`,
  )

/** The jobs under unknown names, as a runner looks for them: it tells each name once. */
class UnknownNames {
  /** When to look for them the next time. */
  next = Date.now()
  private told = new Set<string>()
  private rt: JobsRuntime
  constructor(rt: JobsRuntime) {
    this.rt = rt
  }
  /** Those that have waited for long enough, for the runner to end. */
  async look(): Promise<JobRecord[]> {
    const { names, overdue } = await unknownJobs(this.rt)
    for (const found of names) {
      if (!this.told.has(found.name)) tellUnknown(found)
      this.told.add(found.name)
    }
    // There may be more of them.
    this.next = Date.now() + (overdue.length < UNKNOWN_BATCH ? JOBS_UNKNOWN_EVERY : 0)
    return overdue
  }
}

/** What a host without a runner does once an hour: tells of the jobs that no build knows, and ends the oldest. */
export async function sortOut(rt: JobsRuntime, platform: unknown): Promise<void> {
  const { names, overdue } = await unknownJobs(rt)
  names.forEach(tellUnknown)
  await Promise.all(overdue.map((job) => runOf(rt, job, platform)))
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
  cut?: AbortSignal,
): Promise<RunResult | undefined> => rt.run(job, platform, cut).catch(refused(job))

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
    if (due !== undefined && due <= now) await enqueueTick(rt, s, latestDue(s, due, now), now)
  }
  return drain(rt, platform)
}

/** A running runner. */
export interface Runner {
  /** Looks for due jobs now (after a send in this process). */
  wake(): void
  /** Stops taking jobs; running ones get `grace` ms to finish, then go back to the queue. */
  stop(grace: number): Promise<void>
  /** Whether the queue answers nothing: every question of the last looks failed, and at least two of them. */
  away(): boolean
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

/** The latest tick of `s` up to `now`, if there was one in the last year. */
function lastTick(s: Schedule, now: number): number | undefined {
  // Near ones first: a schedule for each minute has half a million in a year.
  for (const days of [1 / 24, 1, 32, 366]) {
    const due = nextRun(s.cron, now - days * DAY, s.offsetAt)
    if (due !== undefined && due <= now) return latestDue(s, due, now)
  }
  return undefined
}

/** The clock of a runner. It may be set back: a machine can start with a wrong one. */
class Clock {
  /** When the runner started. A tick before that was missed. */
  started = Date.now()
  /** The time at the last look. */
  now = this.started
  /** Whether it was set back since the last look. */
  wentBack(): boolean {
    const last = this.now
    this.now = Date.now()
    this.started = Math.min(this.started, this.now)
    return this.now < last
  }
}

type NextTicks = Map<string, number | undefined>

/**
 * Notes the next tick of each schedule after `now`, unless one before that still waits. When a clock was set back, it
 * would reach the ticks of before late. One that was queued already does not come twice: its lock is still there.
 */
function noteNext(next: NextTicks, scheduled: readonly Schedule[], now: number): void {
  for (const s of scheduled) {
    const due = nextRun(s.cron, now, s.offsetAt)
    if (due !== undefined && due < (next.get(s.name) ?? Infinity)) next.set(s.name, due)
  }
}

/**
 * Starts polling the queue and running the schedules. Where all instances share the queue's locks, a run that was due
 * while none of them was there is made up for, unless `catchUp` is false: the latest one of each schedule.
 */
export function startRunner(
  rt: JobsRuntime,
  options: { platform: unknown; poll?: number | undefined; catchUp?: boolean },
): Runner {
  const poll = options.poll ?? JOBS_POLL
  const scheduled = schedules(rt)
  const clock = new Clock()
  const mark = Math.floor(Math.random() * MINUTE)
  const catchUp = options.catchUp !== false && isShared(rt.queue)
  const next: NextTicks = new Map()
  if (catchUp) for (const s of scheduled) next.set(s.name, lastTick(s, clock.started))
  noteNext(next, scheduled, clock.started)
  /** Each run, also two of one job: a queue may give a job twice. `cut` sends the job back to the queue. */
  const running = new Set<{ cut: AbortController; done: Promise<unknown> }>()
  const busy = new Map<string, number>()
  /** One that a look left out, because the queue had not answered it yet, is asked at the next look. */
  const queue = new Questions(poll, (askedAgain) => (askedAgain ? wake() : arm()))
  const unknown = new UnknownNames(rt)
  let timer: ReturnType<typeof setTimeout> | undefined
  let looking = false
  let again = false
  let stopping = false

  const start = (job: JobRecord): void => {
    busy.set(job.name, (busy.get(job.name) ?? 0) + 1)
    const cut = new AbortController()
    const run = {
      cut,
      done: runOf(rt, job, options.platform, cut.signal).finally(() => {
        busy.set(job.name, (busy.get(job.name) ?? 1) - 1)
        running.delete(run)
        wake()
      }),
    }
    running.add(run)
  }

  const tickOf = (s: Schedule): string => `the schedule of ${s.name}`
  const isDue = (s: Schedule, now: number): boolean => (next.get(s.name) ?? now + 1) <= now
  const schedule = async (s: Schedule): Promise<void> => {
    const now = Date.now()
    const due = next.get(s.name)
    if (due === undefined) return
    const missed = due <= clock.started
    const notes = { mark, again: queue.fails(tickOf(s)), missed }
    await enqueueTick(rt, s, missed ? due : latestDue(s, due, now), now, notes)
    const upto = Math.min(missed ? clock.started : now, Date.now())
    next.set(s.name, nextRun(s.cron, upto, s.offsetAt))
  }

  const free = (name: string, spec: JobSpec): number => spec.concurrency - (busy.get(name) ?? 0)
  const claim = async (name: string, spec: JobSpec): Promise<void> => {
    const now = Date.now()
    await take(await rt.queue.claim(name, free(name, spec), now, rt.leaseUntil(name, now)))
  }
  /** Runs what the queue gave, or gives it back when a stop has begun meanwhile. */
  const take = async (jobs: JobRecord[]): Promise<void> => {
    if (stopping && jobs.length > 0) await rt.queue.release(jobs)
    else for (const job of jobs) start(job)
  }

  /** The next look: after `poll`, or at the next tick. One that failed is tried again after `poll`. */
  const arm = (): void => {
    if (stopping || looking) return
    const now = Date.now()
    let wait = poll
    for (const s of scheduled) {
      const t = next.get(s.name)
      if (t !== undefined && !queue.open(tickOf(s))) wait = Math.min(wait, t - now)
    }
    clearTimeout(timer)
    timer = setTimeout(() => void look(), Math.max(0, wait))
  }

  const look = async (): Promise<void> => {
    if (looking) {
      again = true
      return
    }
    looking = true
    do {
      again = false
      if (clock.wentBack()) noteNext(next, scheduled, clock.now)
      for (const s of scheduled)
        if (!stopping && isDue(s, Date.now())) await queue.ask(tickOf(s), () => schedule(s))
      for (const [name, spec] of Object.entries(rt.specs))
        if (!stopping && free(name, spec) > 0) await queue.ask(name, () => claim(name, spec))
      if (!stopping && Date.now() >= unknown.next)
        await queue.ask('the names', async () => take(await unknown.look()))
    } while (again)
    looking = false
    arm()
  }

  const wake = (): void => {
    if (stopping) return
    clearTimeout(timer)
    timer = setTimeout(() => void look(), 0)
  }

  rt.onSend(() => wake())
  wake()
  return {
    wake,
    away: () => queue.away,
    async stop(grace) {
      stopping = true
      clearTimeout(timer)
      rt.onSend(undefined)
      await atMost(grace, Promise.all([...queue.pending(), ...[...running].map((r) => r.done)]))
      // Another worker runs these again: that may be twice, as at least once allows.
      const left = [...running]
      for (const { cut } of left) cut.abort(new Error('the server stops'))
      await Promise.all(left.map(({ done }) => done))
    },
  }
}
