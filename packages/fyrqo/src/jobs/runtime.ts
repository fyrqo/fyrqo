/**
 * The jobs of one app: `ctx.jobs` (send, the dead letters, retry), and how one queued run is carried out (its
 * context, its timeout, its retry or dead letter). The runner (`runner.ts`) and the hosts' consumers call `run`.
 */

import {
  JOBS_DRIVER,
  JOBS_FAILED_LIST,
  JOBS_MAX_FAILED,
  JOBS_MAX_PAYLOAD_BYTES,
  JOBS_MAX_QUEUED,
} from '#config/defaults'
import { JOBS_LEASE_MARGIN, JOBS_NOTE_PAUSE } from '#config/defaults-jobs'
import { duration } from '#config/duration'
import { logLine } from '#config/log'
import { readLate } from '#config/read-late'
import { startTimer } from '#config/timer'
import { type Data, type Database, deferredDb } from '#data'
import { resolveSchema } from '#openapi'
import { noChannels, type ServerChannels } from '#realtime/senders'
import { contextStores, hostPlatform } from '#router'
import { unlessError } from '#router/answers'
import type { JobDriver, JobRecord, JobSpec, JobsOptions } from '#spec'
import { databaseQueue } from './database.ts'
import {
  backoffDelay,
  type FailedJob,
  type Job,
  type JobContext,
  type JobInfo,
  type Jobs,
  resolveJob,
  type SendOptions,
} from './job.ts'
import { type JobQueue, limited, memoryQueue } from './queue.ts'

/** What happened to a job, for the logs (`fyrqo dev` prints each; servers write one JSON line per run). */
export interface JobEvent {
  event: 'queued' | 'skipped' | 'done' | 'retry' | 'failed'
  name: string
  /** The job's id. `skipped`: the id of the run that goes on, in place of the schedule's next one. */
  id: string
  /** The run's number, from 1 (0 while it has not begun). */
  attempt: number
  /** The request that sent it. */
  requestId?: string
  /** How long the run took, in milliseconds. */
  ms?: number
  /** When it runs (queued, retry). */
  runAt?: number
  error?: string
}

/** A payload its job's schema refuses: `issues` say where and why. */
export class JobPayloadError extends Error {
  override name = 'JobPayloadError'
  readonly issues: { path: string; message: string }[]
  constructor(job: string, issues: { path: string; message: string }[]) {
    super(
      `[fyrqo] ctx.jobs.send("${job}"): the payload is not valid: ${issues.map((i) => `${i.path || '/'} ${i.message}`).join('; ')}`,
    )
    this.issues = issues
  }
}

/** `jobs` options, with the app's own queue in place of a driver name where the handler is made by hand. */
export interface JobsConfig extends Omit<JobsOptions, 'driver'> {
  driver?: JobDriver | JobQueue
}

export interface JobsRuntimeOptions {
  /** The jobs, by name: each module's default export. */
  jobs: Record<string, Job>
  options?: JobsConfig | undefined
  data: Data
  /** `ctx.channels` of a run, for its platform. */
  channels?: ((platform: unknown) => ServerChannels) | undefined
  /** A queue for drivers this module doesn't make (`cloudflare-queues`, made by its host). */
  queue?: JobQueue
  /** Told of a job that became a dead letter (`handleError`). */
  report?: (error: unknown, ctx: JobContext) => void
  /** Where events go. Default: a line per event in dev, one JSON line per finished run otherwise. */
  log?: (event: JobEvent, platform: unknown) => void
  dev?: boolean
  /** Said once when options make no sense (and the default is used). */
  warn?: (message: string) => void
}

/** The outcome of one run: done, queued again, or a dead letter. */
export type RunOutcome = 'done' | 'retry' | 'failed'

/** One run and how it went (`runJobs()` of `fyrqo/test` lists them). */
export interface RunResult {
  id: string
  name: string
  /** The run's number, from 1. */
  attempt: number
  outcome: RunOutcome
  /** What it threw, when it failed. */
  error?: string
}

export interface JobsRuntime {
  /** Each job's options, resolved. */
  readonly specs: Readonly<Record<string, JobSpec>>
  readonly queue: JobQueue
  /** The driver's name (`memory`, `database`, `cloudflare-queues`), or `custom` for the app's own. */
  readonly driver: string
  /** `ctx.jobs` for a request (its id goes on what it sends) or a job; `wake` runs after each send. */
  client(platform: unknown, requestId?: string): Jobs
  /**
   * Runs one claimed job and records what happened (done, retry, dead letter). When `cut` is aborted while its code
   * still works, the job goes back to the queue instead, and there is no result.
   */
  run(job: JobRecord, platform: unknown, cut?: AbortSignal): Promise<RunResult | undefined>
  /**
   * Runs one job's code with its context and timeout: `undefined` when it succeeded, else what it threw, or why `cut`
   * was aborted.
   */
  execute(
    job: JobRecord,
    platform: unknown,
    cut?: AbortSignal,
  ): Promise<{ error: unknown } | undefined>
  /** A job claimed until: now, plus its timeout and a margin. */
  leaseUntil(name: string, now: number): number
  /**
   * After each send (with the job it queued) and retry: the runner (or the host's drain) looks for due jobs, or
   * `fyrqo/test` records what was sent.
   */
  onSend(wake: ((platform: unknown, job?: JobRecord) => void) | undefined): void
  log(event: JobEvent, platform?: unknown): void
}

/** Tells the server that runs the job how it went, for its metrics. */
function tellRan(platform: unknown, { name, event, ms }: JobEvent): void {
  if (typeof platform !== 'object' || platform === null || !('jobRan' in platform)) return
  if (typeof platform.jobRan === 'function') platform.jobRan(name, event, ms)
}

/** The error's text, for logs and the dead letter. */
const text = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** The queue `options.driver` names, on `db` for `database`. */
function queueOf(config: JobsConfig | undefined, db: Database, queue?: JobQueue): JobQueue {
  const driver = config?.driver ?? JOBS_DRIVER
  if (typeof driver === 'object') return driver
  if (queue) return queue
  if (driver === 'database') return databaseQueue(db)
  return memoryQueue({
    maxQueued: config?.maxQueued ?? JOBS_MAX_QUEUED,
    maxFailed: config?.maxFailed ?? JOBS_MAX_FAILED,
  })
}

/** The default log: readable lines in dev; one JSON line per finished run elsewhere (queued is quiet). */
function defaultLog(dev: boolean): (e: JobEvent, platform: unknown) => void {
  if (!dev)
    return (e, platform) => {
      if (e.event !== 'queued') logLine(platform, JSON.stringify({ job: e }), 'log')
    }
  return (e) => {
    const id = `${e.name}#${e.id.slice(0, 8)}`
    if (e.event === 'queued') console.log(`[fyrqo] job ${id} queued`)
    else if (e.event === 'skipped')
      console.log(`[fyrqo] job ${id} has not ended: the next run of its schedule is left out`)
    else if (e.event === 'done') console.log(`[fyrqo] job ${id} done in ${e.ms} ms`)
    else if (e.event === 'retry')
      console.warn(
        `[fyrqo] job ${id} failed (attempt ${e.attempt}): ${e.error}; again in ${Math.round(((e.runAt ?? 0) - Date.now()) / 1000)} s`,
      )
    else console.error(`[fyrqo] job ${id} failed for good (attempt ${e.attempt}): ${e.error}`)
  }
}

/** The bytes of a payload as JSON. */
const jsonBytes = (value: unknown): number =>
  value === undefined ? 0 : new TextEncoder().encode(JSON.stringify(value)).byteLength

const withChannels = readLate<
  { o: JobsRuntimeOptions; platform: unknown },
  Pick<JobContext, 'channels'>
>({ channels: ({ o, platform }) => o.channels?.(platform) ?? noChannels })

function runContext(
  o: JobsRuntimeOptions,
  job: JobRecord,
  platform: unknown,
  signal: AbortSignal,
  spec: JobSpec | undefined,
  client: JobsRuntime['client'],
): JobContext {
  const requestId = job.requestId ?? job.id
  return withChannels(
    {
      job: jobInfo(job, spec),
      requestId,
      platform: hostPlatform(platform),
      ...contextStores(o.data),
      jobs: client(platform, requestId),
      signal,
    },
    { o, platform },
  )
}

/** The jobs runtime of an app. */
export function createJobs(o: JobsRuntimeOptions): JobsRuntime {
  const warn = o.warn ?? ((m: string) => console.warn(m))
  const specs: Record<string, JobSpec> = {}
  for (const [name, def] of Object.entries(o.jobs)) specs[name] = resolveJob(name, def, warn)
  // `ctx.db` is made on first use: a driver of the app's may need the host's bindings.
  const db = deferredDb(() => o.data.db)
  const queue = limited(queueOf(o.options, db, o.queue))
  const driver =
    typeof o.options?.driver === 'object' ? 'custom' : (o.options?.driver ?? JOBS_DRIVER)
  const maxBytes = o.options?.maxPayloadBytes ?? JOBS_MAX_PAYLOAD_BYTES
  const log = o.log ?? defaultLog(o.dev ?? false)
  let wake: ((platform: unknown, job?: JobRecord) => void) | undefined

  const send = async (
    platform: unknown,
    requestId: string | undefined,
    name: string,
    payload: unknown,
    options: SendOptions = {},
  ): Promise<string> => {
    const value = await checkedPayload(o.jobs, name, payload, maxBytes)
    const job = newRecord(name, value, options, requestId)
    const id = await queue.push(job)
    if (id === job.id) {
      const queued: JobEvent = { event: 'queued', name, id, attempt: 0, runAt: job.runAt }
      log(requestId ? { ...queued, requestId } : queued, platform)
      wake?.(platform, job)
    }
    return id
  }

  const client = (platform: unknown, requestId?: string): Jobs => ({
    send: (name, ...args) => send(platform, requestId, name, args[0], args[1]),
    failed: async (limit = JOBS_FAILED_LIST) => (await queue.failed(limit)).map(failedJob),
    retry: async (id) => {
      const ok = await queue.retry(id, Date.now())
      if (ok) wake?.(platform)
      return ok
    },
  })

  const leaseUntil = (name: string, now: number): number =>
    now + (specs[name]?.timeout ?? 0) + JOBS_LEASE_MARGIN

  const contexts = new WeakMap<JobRecord, JobContext>()
  const execute = async (
    job: JobRecord,
    platform: unknown,
    cut?: AbortSignal,
  ): Promise<{ error: unknown } | undefined> => {
    const def = o.jobs[job.name]
    const spec = specs[job.name]
    if (!def || !spec) return { error: new Error(`no job named "${job.name}" in this build`) }
    const controller = new AbortController()
    const ctx = runContext(o, job, platform, controller.signal, spec, client)
    contexts.set(job, ctx)
    return timed(() => def.run(ctx, job.payload), spec.timeout, controller, cut)
  }

  const run: JobsRuntime['run'] = async (job, platform, cut) => {
    const started = Date.now()
    const spec = specs[job.name]
    const failure =
      spec && job.attempts > spec.attempts
        ? { error: new Error('Attempt limit exhausted after an expired lease') }
        : await execute(job, platform, cut)
    // Whoever takes the job now notes how it went: what its code still does here must not end that run.
    if (cut?.aborted && failure?.error === cut.reason) {
      await queue.release([job])
      return undefined
    }
    const now = Date.now()
    const base = {
      name: job.name,
      id: job.id,
      attempt: job.attempts,
      ms: now - started,
      ...(job.requestId ? { requestId: job.requestId } : {}),
    }
    const result = { id: job.id, name: job.name, attempt: job.attempts }
    const noted = async (note: () => Promise<void>, event: JobEvent): Promise<void> => {
      await persist(note, leaseUntil(job.name, started), cut)
      tellRan(platform, event)
      log(event, platform)
    }
    if (failure === undefined) {
      await noted(() => queue.complete(job.id), { event: 'done', ...base })
      return { ...result, outcome: 'done' }
    }
    const error = text(failure.error)
    if (spec && job.attempts < spec.attempts) {
      const runAt = now + backoffDelay(spec, job.attempts)
      const event: JobEvent = { event: 'retry', ...base, runAt, error }
      await noted(() => queue.fail(job, error, runAt, now), event)
      return { ...result, outcome: 'retry', error }
    }
    await noted(() => queue.fail(job, error, null, now), { event: 'failed', ...base, error })
    // There was no run to make a context when its last lease had run out, or when this build has no such job.
    const ended = AbortSignal.abort(failure.error)
    o.report?.(
      failure.error,
      contexts.get(job) ?? runContext(o, job, platform, ended, spec, client),
    )
    return { ...result, outcome: 'failed', error }
  }

  return {
    specs,
    queue,
    driver,
    client,
    run,
    execute,
    leaseUntil,
    onSend(fn) {
      wake = fn
    },
    log,
  }
}

/**
 * Notes in the queue what a run did. When that fails it is tried again while the job is held (`until`): a job that has
 * ended would run a second time, or be a dead letter, because its database was away for a moment. Once `cut` is aborted
 * it is tried at once, and that is the last time.
 */
async function persist(
  note: () => Promise<void>,
  until: number,
  cut: AbortSignal | undefined,
): Promise<void> {
  for (let pause = JOBS_NOTE_PAUSE; ; pause *= 4) {
    const last = cut?.aborted
    try {
      return await note()
    } catch (e) {
      if (last || Date.now() + pause > until) throw e
    }
    await new Promise<void>((next) => {
      if (cut?.aborted) return next()
      const stop = startTimer(pause, next)
      cut?.addEventListener('abort', () => {
        stop()
        next()
      })
    })
  }
}

/** The run a job's code is in: this attempt (from 1) of at most its spec's. */
function jobInfo(job: JobRecord, spec: JobSpec | undefined): JobInfo {
  return {
    id: job.id,
    name: job.name,
    attempt: Math.max(1, job.attempts),
    attempts: spec?.attempts ?? 1,
  }
}

/** The payload `send()` queues: checked by the job's schema (its parsed value), and not over `maxBytes` as JSON. */
async function checkedPayload(
  jobs: Record<string, Job>,
  name: string,
  payload: unknown,
  maxBytes: number,
): Promise<unknown> {
  const def = jobs[name]
  if (!def)
    throw new Error(
      `[fyrqo] ctx.jobs.send: no job named "${name}" (a module src/jobs/${name}.ts)${Object.keys(jobs).length ? `; there are ${Object.keys(jobs).join(', ')}` : ''}`,
    )
  let value = payload
  if (def.payload !== undefined) {
    const checked = await resolveSchema(def.payload).check(payload, '', false)
    if (checked.issues.length) throw new JobPayloadError(name, checked.issues)
    value = checked.value
  }
  const bytes = jsonBytes(value)
  if (bytes > maxBytes)
    throw new Error(
      `[fyrqo] ctx.jobs.send("${name}"): the payload is ${bytes} bytes as JSON, over jobs.maxPayloadBytes (${maxBytes}): send an id and read the rest in the job`,
    )
  return value
}

/** A new job of `name`, due after `options.delay`. */
function newRecord(
  name: string,
  value: unknown,
  options: SendOptions,
  requestId: string | undefined,
): JobRecord {
  const now = Date.now()
  const delay = options.delay === undefined ? 0 : duration(options.delay, 'ctx.jobs.send: delay')
  const job: JobRecord = {
    id: crypto.randomUUID(),
    name,
    attempts: 0,
    runAt: now + delay,
    createdAt: now,
  }
  if (value !== undefined) job.payload = value
  if (options.key !== undefined) job.key = options.key
  if (requestId !== undefined) job.requestId = requestId
  return job
}

/** A dead letter as `ctx.jobs.failed()` gives it. */
function failedJob(j: JobRecord): FailedJob {
  const out: FailedJob = {
    id: j.id,
    name: j.name,
    payload: j.payload,
    attempts: j.attempts,
    error: j.error ?? '',
    failedAt: j.failedAt ?? 0,
  }
  if (j.requestId !== undefined) out.requestId = j.requestId
  return out
}

/**
 * Runs `fn` for at most `ms`, or until `cut` is aborted: then `controller` is, and the run fails. Resolves with what it
 * threw.
 */
async function timed(
  fn: () => unknown,
  ms: number,
  controller: AbortController,
  cut: AbortSignal | undefined,
): Promise<{ error: unknown } | undefined> {
  let stop: (() => void) | undefined
  const early = new Promise<never>((_, reject) => {
    const end = (e: unknown): void => {
      controller.abort(e)
      reject(e)
    }
    stop = startTimer(ms, () => end(new Error(`timed out after ${ms} ms`)))
    cut?.addEventListener('abort', () => end(cut.reason))
  })
  try {
    unlessError(await Promise.race([Promise.resolve().then(fn), early]))
    return undefined
  } catch (error) {
    return { error }
  } finally {
    stop?.()
  }
}
