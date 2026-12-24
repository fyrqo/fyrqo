/**
 * What the request handler and the hosts get from the jobs of an app: `ctx.jobs`, the runner a server starts, the
 * calls a host's cron and Cloudflare's queue consumer make, the cron path, and the list `fyrqo jobs` prints.
 */

import { JOBS_QUEUE_BINDING } from '#config/defaults'
import { JOBS_CRON_PATH, JOBS_CRON_SECRET_ENV } from '#config/defaults-jobs'
import { sameSecret } from '#config/text'
import { deferredDb, deferredKv } from '#data'
import type { JobSpec } from '#spec'
import { cloudflareQueue, consume, type QueueBatch } from './cloudflare.ts'
import { nextRun } from './cron.ts'
import { databaseQueue } from './database.ts'
import type { Jobs } from './job.ts'
import {
  deferredQueue,
  isShared,
  type JobQueue,
  memoryQueue,
  type QueueNames,
  renamed,
} from './queue.ts'
import {
  drain,
  type Runner,
  schedules,
  sortOut,
  startRunner,
  throwFailures,
  tick,
} from './runner.ts'
import { createJobs, type JobsRuntime, type JobsRuntimeOptions } from './runtime.ts'

export interface JobsHostOptions extends Omit<JobsRuntimeOptions, 'queue'> {
  /** The platform's bindings (Workers `env`), for the stores and the queue producer. */
  bindings: () => Record<string, unknown> | undefined
  /** Hands the host's bindings to the stores, before a run outside a request (queue, cron). */
  bind(platform: unknown): void
  /** Keeps a task alive past the response (`waitUntil`), where the host has it. */
  waitUntil(platform: unknown, task: Promise<unknown>): void
  /** The host's own part of a request's platform, without what is its visitor's. */
  unvisited(platform: unknown): unknown
  /** `data.db` is set: the `cloudflare-queues` driver keeps its dead letters there. */
  hasDb: boolean
  /** The app's own queue (`drivers.queue` in `src/hooks.ts`), in place of the one `jobs.driver` names. */
  own?: (() => JobQueue) | undefined
  /** The jobs that have another name in the queue, which other apps use too. */
  names?: QueueNames | undefined
  /** The jobs of those apps, by their names in the queue. */
  others?: readonly string[] | undefined
}

/** A job, as `fyrqo jobs` lists it. */
export interface JobSummary extends JobSpec {
  name: string
  /** The next run of its schedule (ms), when it has one. */
  next?: number
}

export interface JobsHost {
  readonly runtime: JobsRuntime
  /** The driver's name (`memory`, `database`, `cloudflare-queues`, `custom`). */
  readonly driver: string
  /** `ctx.jobs` of a request (or of hooks and endpoints alike). */
  client(platform: unknown, requestId?: string): Jobs
  /** Starts the runner of a long-lived server (and `fyrqo dev`): polls, schedules, stops gracefully. */
  start(platform: unknown): Runner
  /** The jobs of the build. */
  readonly names: readonly string[]
  /** Whether all instances have the same queue. */
  shared(): boolean
  /** How many jobs are due and have not ended, and how many are dead letters; `undefined`: the queue can't say. */
  counts(): Promise<{ waiting: number; dead: number } | undefined>
  /** A server that runs no jobs (`--jobs off`): what it sends waits in the queue for another process. */
  queueOnly(): void
  /**
   * A host's cron fired at `time`: queues what is due, and runs it where no runner or consumer does. `jobsCron` is
   * `false` for a cron of the app's own beside the jobs' one: it leaves the schedules to that one, unless all instances
   * share the queue's locks.
   */
  scheduled(time: number, platform: unknown, jobsCron?: boolean): Promise<void>
  /** A batch of the jobs queue (`cloudflare-queues`). */
  consume(batch: QueueBatch, platform: unknown): Promise<void>
  /**
   * `GET /_fyrqo/jobs/cron` with `Authorization: Bearer $CRON_SECRET`: a host's or an outside scheduler's tick
   * (Vercel's crons). `undefined` for any other request, and when no secret is set (the path is then not there).
   */
  cron(
    request: Request,
    platform: unknown,
    env: (name: string) => unknown,
  ): Promise<Response> | undefined
  /** The jobs, their options and next run. */
  list(now: number): JobSummary[]
}

/** The jobs of an app, as its handler and hosts use them. */
export function jobsHost(o: JobsHostOptions): JobsHost {
  const options = o.own
    ? { ...o.options, driver: renamed(deferredQueue(o.own), o.names, o.others) }
    : o.options
  if (o.own && o.options?.driver !== undefined)
    (o.warn ?? console.warn)(
      '[fyrqo] `jobs.driver` in fyrqo.config.ts is replaced by `drivers.queue` in src/hooks.ts',
    )
  const driver = options?.driver
  const inDatabase = (): JobQueue =>
    renamed(databaseQueue(deferredDb(() => o.data.db)), o.names, o.others)
  const cf =
    driver === 'cloudflare-queues'
      ? cloudflareQueue({
          bindings: o.bindings,
          binding: o.options?.binding ?? JOBS_QUEUE_BINDING,
          store: o.hasDb ? inDatabase() : memoryQueue(),
          kv: deferredKv(() => o.data.kv),
        })
      : undefined
  const queue = cf ?? (driver === 'database' ? inDatabase() : undefined)
  const runtime = createJobs({ ...o, options, ...(queue ? { queue } : {}) })
  // Where no runner lives (serverless hosts), a send runs what is due in the background of its request; a server's
  // runner takes this over when it starts. Cloudflare's consumer runs the queue's jobs itself.
  const background = (platform: unknown): void => {
    if (cf) return
    // Whoever sent them: they are no jobs of this visitor's. And nobody else hears of a queue that fails here.
    const ran = drain(runtime, o.unvisited(platform)).catch((e) =>
      console.error('[fyrqo] jobs: the queue failed:', e),
    )
    o.waitUntil(platform, ran)
  }
  runtime.onSend(background)
  const scheduled = async (time: number, platform: unknown, jobsCron = true): Promise<void> => {
    o.bind(platform)
    const failures: unknown[] = []
    const failed = (e: unknown): void => void failures.push(e)
    if (jobsCron || isShared(runtime.queue)) await tick(runtime, time).catch(failed)
    if (!cf) await drain(runtime, platform).catch(failed)
    if (!cf && new Date(time).getUTCMinutes() === 0) await sortOut(runtime, platform).catch(failed)
    throwFailures(failures)
  }
  return {
    runtime,
    driver: runtime.driver,
    names: Object.keys(runtime.specs),
    shared: () => isShared(runtime.queue),
    async counts() {
      const names = await runtime.queue.counts?.(Date.now())
      const sum = (of: 'waiting' | 'dead'): number =>
        names?.reduce((n, count) => n + count[of], 0) ?? 0
      return names && { waiting: sum('waiting'), dead: sum('dead') }
    },
    queueOnly: () => runtime.onSend(undefined),
    client: (platform, requestId) => runtime.client(platform, requestId),
    start(platform) {
      o.bind(platform)
      // Whoever starts `fyrqo dev` in the morning wants no nightly report.
      return startRunner(runtime, { platform, poll: o.options?.poll, catchUp: !o.dev })
    },
    scheduled,
    async consume(batch, platform) {
      o.bind(platform)
      if (!cf)
        throw new Error(
          `[fyrqo] jobs: a batch of ${batch.queue} arrived, and jobs.driver is not cloudflare-queues`,
        )
      await consume(runtime, cf, batch, platform)
    },
    cron(request, platform, env) {
      if (new URL(request.url).pathname !== JOBS_CRON_PATH) return undefined
      const secret = env(JOBS_CRON_SECRET_ENV)
      if (typeof secret !== 'string' || secret === '') return undefined
      const given = request.headers.get('authorization') ?? ''
      if (!sameSecret(given, `Bearer ${secret}`))
        return Promise.resolve(new Response('Unauthorized', { status: 401 }))
      return scheduled(Date.now(), o.unvisited(platform)).then(
        () => new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } }),
      )
    },
    list(now) {
      const next = new Map(
        schedules(runtime).map((s) => [s.name, nextRun(s.cron, now, s.offsetAt)]),
      )
      return Object.entries(runtime.specs).map(([name, spec]) => {
        const at = next.get(name)
        return { name, ...spec, ...(at === undefined ? {} : { next: at }) }
      })
    },
  }
}
