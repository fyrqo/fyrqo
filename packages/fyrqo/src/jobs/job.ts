/**
 * `job({ payload, retry, timeout, concurrency, schedule, run })`: what a module in `src/jobs/` default-exports
 * (RFC 0023). Its options resolve to a `JobSpec`, the shape both runtimes run a job with.
 */

import {
  JOB_ATTEMPTS,
  JOB_BACKOFF,
  JOB_CONCURRENCY,
  JOB_MAX_DELAY,
  JOB_MIN_DELAY,
  JOB_OVERLAP,
  JOB_TIMEOUT,
} from '#config/defaults'
import { duration } from '#config/duration'
import { type InferSource, resolveSchema, type SchemaSource, type TypeOnly } from '#openapi'
import type { ServerChannels } from '#realtime/senders'
import type { AppDatabase, AppDbs, AppFiles, AppKv, AppKvs, AppPlatform } from '#router'
import type { Backoff, JobSpec } from '#spec'
import { CronError, parseCron } from './cron.ts'
import { knownZone } from './zone.ts'

/** Milliseconds, or `'90s'`, `'15m'`, `'1h'`, `'2d'`, `'250ms'`. */
export type Duration = number | `${number}${'ms' | 's' | 'm' | 'h' | 'd'}`

/** How a failing job is retried. */
export interface RetryOptions {
  /** Runs at most, the first included. Default 3. */
  attempts?: number
  /** How the wait grows: `exponential` (default; doubles), `linear` (adds `minDelay`) or `fixed`. */
  backoff?: Backoff
  /** The wait before the first retry. Default `'10s'`. */
  minDelay?: Duration
  /** The longest wait. Default `'1h'`. */
  maxDelay?: Duration
}

/** The run a job's code is in. */
export interface JobInfo {
  id: string
  name: string
  /** This run's number, from 1. */
  attempt: number
  /** Runs at most (`retry.attempts`). */
  attempts: number
}

/** `send()` options. */
export interface SendOptions {
  /** Run no sooner than this from now (`'5m'`). */
  delay?: Duration
  /** One waiting or running job per key: sending again while one is gives back its id. */
  key?: string
}

/** A dead letter: a job that failed its last attempt. */
export interface FailedJob {
  id: string
  name: string
  payload: unknown
  attempts: number
  error: string
  failedAt: number
  requestId?: string
}

/** The jobs of the app, by name (`src/jobs/<name>.ts`); written by `fyrqo sync`, so `send()` is typed. */
// biome-ignore lint/suspicious/noEmptyInterface: filled in by declaration merging.
export interface JobRegistry {}

/** A job's name: one of `src/jobs`, once `fyrqo sync` has written them. */
export type JobName = [keyof JobRegistry] extends [never] ? string : keyof JobRegistry & string

/** What a job's `run` takes as its payload. */
export type JobPayload<N> = N extends keyof JobRegistry
  ? JobRegistry[N] extends { default: Job<infer P> }
    ? P
    : unknown
  : unknown

/** `send(name, payload)`, the payload optional when the job takes none. */
export type SendArgs<N> =
  undefined extends JobPayload<N>
    ? [payload?: JobPayload<N>, options?: SendOptions]
    : [payload: JobPayload<N>, options?: SendOptions]

/** `ctx.jobs`: queue work that must happen, see the dead letters, retry one. The same on both runtimes. */
export interface Jobs {
  /** Queues a run of the job `name`; resolves with its id once queued. The payload is checked by its schema. */
  send<N extends JobName>(name: N, ...args: SendArgs<N>): Promise<string>
  /** The dead letters, newest first (`limit`: default 100). */
  failed(limit?: number): Promise<FailedJob[]>
  /** Queues a dead letter again, with its attempts counted from zero. False when there is none with that id. */
  retry(id: string): Promise<boolean>
}

/** What a job's `run` receives. */
export interface JobContext {
  job: JobInfo
  /** The request that sent it, for logs and error reports; the job's id for a scheduled run. */
  requestId: string
  /** Host bindings (Cloudflare `env`, the server's `env`). */
  platform: AppPlatform
  /** The stores loaders get (`ctx.kv`, `ctx.db`…), typed as theirs. */
  kv: AppKv
  db: AppDatabase
  files: AppFiles
  kvs: AppKvs
  dbs: AppDbs
  jobs: Jobs
  /** The app's channels, as loaders get them: `ctx.channels.orders.to(room).emit('status', data)`. */
  channels: ServerChannels
  /** Aborted when the run's `timeout` passes, or when a server that stops gives the job back to the queue. */
  signal: AbortSignal
}

/** A job's options. */
export interface JobOptions {
  /** How a failing run is retried. */
  retry?: RetryOptions
  /** How long one run may take. Default `'60s'`. */
  timeout?: Duration
  /** Runs of this job at once, per process. Default 1. */
  concurrency?: number
  /** A cron expression (`'0 2 * * *'`, `'@daily'`): the job runs on it, once across instances. */
  schedule?: string
  /** The schedule's IANA time zone (`'Europe/London'`). Default UTC. */
  timezone?: string
  /** Whether the schedule starts another run while the last one waits or runs. Default false: that run is left out. */
  overlap?: boolean
}

/** A job, as `job()` returns it. */
export interface Job<P = unknown> extends JobOptions {
  readonly '~job': true
  payload?: SchemaSource
  run(ctx: JobContext, payload: P): unknown
}

/** Declares a job: `export default job({ payload: s.object({…}), async run(ctx, payload) {…} })`. */
export function job<S extends SchemaSource = TypeOnly<undefined>>(
  definition: JobOptions & {
    /** The payload's schema: any schema source (RFC 0021). Checked when it is sent. */
    payload?: S
    run(ctx: JobContext, payload: InferSource<S>): unknown
  },
): Job<InferSource<S>> {
  return { ...definition, '~job': true }
}

/** Whether a module's default export is a job. */
export function isJob(value: unknown): value is Job {
  return (
    typeof value === 'object' &&
    value !== null &&
    Reflect.get(value, '~job') === true &&
    typeof Reflect.get(value, 'run') === 'function'
  )
}

/** A whole number from 1, or the default (with a warning) for anything else. */
function count(value: unknown, fallback: number, what: string, warn: (m: string) => void): number {
  if (value === undefined) return fallback
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1) return value
  warn(`${what}: ${String(value)} is not a whole number from 1; ${fallback} is used`)
  return fallback
}

/** Milliseconds of a duration option, or the default (with a warning) when it isn't one. */
function ms(
  value: Duration | undefined,
  fallback: number,
  what: string,
  warn: (m: string) => void,
) {
  if (value === undefined) return fallback
  try {
    return duration(value, what)
  } catch (e) {
    warn(`${e instanceof Error ? e.message : String(e)}; ${fallback} ms is used`)
    return fallback
  }
}

const BACKOFFS: readonly string[] = ['exponential', 'linear', 'fixed']
const isBackoff = (v: unknown): v is Backoff => typeof v === 'string' && BACKOFFS.includes(v)

/**
 * A job's options with the defaults applied, as both runtimes run it. Options that make no sense are said through
 * `warn` and replaced by the default: a bad schedule or time zone leaves the job unscheduled (it still runs when sent).
 */
export function resolveJob(name: string, def: Job, warn: (m: string) => void): JobSpec {
  const at = `[fyrqo] job ${name}`
  const retry = def.retry ?? {}
  const backoff = retry.backoff ?? JOB_BACKOFF
  const minDelay = ms(retry.minDelay, JOB_MIN_DELAY, `${at}: retry.minDelay`, warn)
  const spec: JobSpec = {
    attempts: count(retry.attempts, JOB_ATTEMPTS, `${at}: retry.attempts`, warn),
    backoff: isBackoff(backoff) ? backoff : JOB_BACKOFF,
    minDelay,
    maxDelay: Math.max(minDelay, ms(retry.maxDelay, JOB_MAX_DELAY, `${at}: retry.maxDelay`, warn)),
    timeout: ms(def.timeout, JOB_TIMEOUT, `${at}: timeout`, warn),
    concurrency: count(def.concurrency, JOB_CONCURRENCY, `${at}: concurrency`, warn),
  }
  if (!isBackoff(backoff))
    warn(`${at}: retry.backoff "${String(backoff)}" is not ${BACKOFFS.join(', ')}; ${JOB_BACKOFF}`)
  if (def.payload !== undefined) {
    const json = resolveSchema(def.payload).json
    if (json) spec.payload = json
  }
  if (def.schedule !== undefined) {
    try {
      parseCron(def.schedule)
      spec.schedule = def.schedule
    } catch (e) {
      if (!(e instanceof CronError)) throw e
      warn(`${at}: schedule "${def.schedule}": ${e.message}; it is not scheduled`)
    }
  }
  if (def.timezone !== undefined) {
    if (knownZone(def.timezone)) spec.timezone = def.timezone
    else warn(`${at}: timezone "${def.timezone}" is not one this host knows; UTC is used`)
  }
  if (def.overlap ?? JOB_OVERLAP) spec.overlap = true
  return spec
}

/** Milliseconds to wait before the next run of a job that has failed `failures` times (from 1). */
export function backoffDelay(
  spec: Pick<JobSpec, 'backoff' | 'minDelay' | 'maxDelay'>,
  failures: number,
): number {
  const n = Math.max(1, failures)
  const grown =
    spec.backoff === 'fixed'
      ? spec.minDelay
      : spec.backoff === 'linear'
        ? spec.minDelay * n
        : spec.minDelay * 2 ** Math.min(n - 1, 1023)
  return Math.min(grown, spec.maxDelay)
}
