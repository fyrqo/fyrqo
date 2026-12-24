/**
 * Jobs in tests (RFC 0024): what the code under test sent (`ctx.jobs.sent()`, `app.jobs.sent()`), and `runJobs()`,
 * which does at once what a server's runner would have done by now, `clock` included: the schedules' ticks, delayed
 * jobs once due, retries after their backoff. Nothing runs by itself in a test.
 */
import { duration } from '#config/duration'
import type { Data } from '#data'
import {
  createJobs,
  isJob,
  type Job,
  type JobContext,
  type JobRecord,
  type Jobs,
  type JobsHost,
  type JobsRuntime,
  type RunResult,
  runDue,
  type SendOptions,
} from '#jobs'

/** A job the code under test sent. */
export interface SentJob {
  id: string
  /** The job's name (`src/jobs/<name>.ts`). */
  name: string
  /** The payload, as the job's schema parsed it. */
  payload: unknown
  /** When it is due (ms since the epoch): when it was sent, plus its `delay`. */
  runAt: number
  key?: string
  /** The request that sent it. */
  requestId?: string
}

/** What a test reads of the jobs sent: `ctx.jobs` of `createContext`, `app.jobs` of `loadApp`. */
export interface SentJobs {
  /**
   * The jobs sent so far (since the last `clear()`), in order. A send with the `key` of a job that is still waiting
   * queues nothing, and is not listed again.
   */
  sent(): Promise<SentJob[]>
  /** Forgets what was sent so far. Queued jobs stay queued. */
  clear(): Promise<void>
}

/** One run `runJobs()` made, and how it went: `done`, `retry` (queued again after its backoff) or `failed`. */
export type JobRun = RunResult

/** What a test passes to `runJobs`: a context from `createContext`, or an app from `loadApp`. */
export interface HasJobs {
  readonly jobs: SentJobs
}

type Run = () => Promise<JobRun[]>

/** How to run the jobs of each context and app the kit made. */
const runners = new WeakMap<object, Run>()
/** The apps `loadApp` loaded and that are not closed: what `runJobs()` runs with no argument. */
const open = new Set<Run>()

/** Makes `target` something `runJobs` runs; `everywhere`: `runJobs()` with no argument runs it too, until removed. */
export function registerJobs(target: object, run: Run, everywhere = false): () => void {
  runners.set(target, run)
  if (everywhere) open.add(run)
  return () => {
    open.delete(run)
  }
}

/**
 * Runs the jobs that are due now, as a server's runner would have by now: a delayed job once `clock` has passed its
 * delay, a retry once its backoff has passed, and each schedule whose tick came since the last call (its latest tick,
 * once). Repeats until nothing is due (what a job sends runs too, when it is due). Resolves with the runs, in order.
 *
 * `runJobs(app)` runs the jobs of an app from `loadApp`, `runJobs(ctx)` those of a context from
 * `createContext({ jobs })`; with no argument, those of every app `loadApp` loaded and that is not closed.
 */
export async function runJobs(target?: HasJobs): Promise<JobRun[]> {
  if (target === undefined) {
    const runs: JobRun[] = []
    for (const run of [...open]) runs.push(...(await run()))
    return runs
  }
  const run = runners.get(target)
  if (!run)
    throw new Error(
      '[fyrqo/test] runJobs: pass a context from createContext() or an app from loadApp()',
    )
  return run()
}

/** A queued job as a test reads it. */
export function sentJob(job: JobRecord): SentJob {
  const out: SentJob = { id: job.id, name: job.name, payload: job.payload, runAt: job.runAt }
  if (job.key !== undefined) out.key = job.key
  if (job.requestId !== undefined) out.requestId = job.requestId
  return out
}

/** A list of sent jobs, read and cleared as `SentJobs`. */
function recorder(): { list: SentJob[]; jobs: SentJobs } {
  const list: SentJob[] = []
  return {
    list,
    jobs: {
      sent: async () => list.map((j) => ({ ...j })),
      clear: async () => {
        list.length = 0
      },
    },
  }
}

/**
 * The jobs of a runtime under test: what it queues from sends is recorded and waits (nothing runs it in the
 * background), and `run` does what its runner would have done since the last call.
 */
export function testRuntime(rt: JobsRuntime, platform: unknown): { jobs: SentJobs; run: Run } {
  const { list, jobs } = recorder()
  rt.onSend((_platform, job) => {
    if (job) list.push(sentJob(job))
  })
  let since = Date.now()
  const run = async (): Promise<JobRun[]> => {
    const now = Date.now()
    const runs = await runDue(rt, platform, since, now)
    since = now
    return runs
  }
  return { jobs, run }
}

/** Whether a built handler's `jobs` is a jobs host (its own copy of the code, so checked by shape). */
export function isJobsHost(value: unknown): value is JobsHost {
  if (typeof value !== 'object' || value === null) return false
  const runtime: unknown = Reflect.get(value, 'runtime')
  return (
    typeof runtime === 'object' &&
    runtime !== null &&
    typeof Reflect.get(runtime, 'onSend') === 'function' &&
    typeof Reflect.get(runtime, 'run') === 'function'
  )
}

/** `ctx.jobs` of `createContext`: the jobs the test gave, a `Jobs` of its own, or none. */
export type ContextJobs = Jobs | Record<string, Job>

const isModules = (value: ContextJobs): value is Record<string, Job> =>
  Object.values(value).every(isJob)

const NO_MODULES =
  "[fyrqo/test] runJobs: this context has no jobs to run: give it the app's, createContext({ jobs: { 'send-receipt': sendReceipt } })"

/**
 * `ctx.jobs` of a context and how `runJobs(ctx)` runs them. With the job modules, sends are checked by their schemas
 * and queued in memory, and the runs share the context's stores. Otherwise each send is only recorded.
 */
export function contextJobs(o: {
  jobs: ContextJobs | undefined
  data: Data
  platform: unknown
  requestId: string
  channels: JobContext['channels']
}): { jobs: Jobs & SentJobs; run: Run } {
  if (o.jobs !== undefined && isModules(o.jobs)) {
    const { jobs, data, channels } = o
    const rt = createJobs({ jobs, data, channels: () => channels, log: () => {} })
    const test = testRuntime(rt, o.platform)
    return { jobs: { ...rt.client(o.platform, o.requestId), ...test.jobs }, run: test.run }
  }
  const { list, jobs } = recorder()
  const inner = o.jobs
  const record = (id: string, name: string, payload: unknown, options: SendOptions = {}): void => {
    const delay = options.delay === undefined ? 0 : duration(options.delay, 'ctx.jobs.send: delay')
    const job: SentJob = { id, name, payload, runAt: Date.now() + delay, requestId: o.requestId }
    if (options.key !== undefined) job.key = options.key
    list.push(job)
  }
  const run = async (): Promise<JobRun[]> => {
    throw new Error(NO_MODULES)
  }
  return {
    jobs: {
      async send(name, ...args) {
        const id = inner ? await inner.send(name, ...args) : crypto.randomUUID()
        record(id, name, args[0], args[1])
        return id
      },
      failed: async (limit) => (inner ? inner.failed(limit) : []),
      retry: async (id) => (inner ? inner.retry(id) : false),
      ...jobs,
    },
    run,
  }
}
