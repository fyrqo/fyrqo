/**
 * The jobs of an app, as the handler holds them (RFC 0023). The `#jobs` code reaches the server bundle only through
 * the generated entry, which passes `jobsHost` when the app has a `src/jobs` module: an app without jobs bundles none.
 */
import { readEnv } from '#config'
import { logError } from '#config/log'
import type { Data } from '#data'
import type { Job, JobQueue, Jobs, JobsConfig, JobsHost, jobsHost } from '#jobs'
import type { Hooks } from './app-types.ts'
import { inBackground } from './background.ts'
import { waitUntil } from './cache.ts'
import { telling } from './in-request.ts'
import { platformEnv, sharedPlatform } from './platform.ts'

/** What the generated entry passes: the job modules' default exports, and the code that runs them. */
export interface AppJobs {
  modules: Record<string, Job>
  host: typeof jobsHost
  /** What jobs are called in a queue that another app uses too, which has jobs of the same names. */
  names?: Readonly<Record<string, string>>
  /** The jobs of the other apps in that queue, by their names there. */
  others?: readonly string[]
}

const none = (): Promise<never> =>
  Promise.reject(new Error('[fyrqo] ctx.jobs: this app has no jobs (a module in src/jobs/)'))

/** `ctx.jobs` of an app without jobs: sending says so. */
export const noJobs: Jobs = { send: none, failed: async () => [], retry: async () => false }

/** The jobs host of an app, or `undefined` when it has none. */
export function appJobs(o: {
  jobs: AppJobs | undefined
  options: JobsConfig | undefined
  data: Data
  /** `data.db` or `drivers.db` is set. */
  hasDb: boolean
  /** `drivers.queue`, if the app has one. */
  queue: (() => JobQueue) | undefined
  bindings: () => Record<string, unknown> | undefined
  bind: (platform: unknown) => void
  hooks: Hooks | undefined
  dev: boolean
}): JobsHost | undefined {
  if (!o.jobs) return undefined
  return o.jobs.host({
    jobs: o.jobs.modules,
    names: o.jobs.names,
    others: o.jobs.others,
    options: o.options,
    data: o.data,
    bindings: o.bindings,
    bind: o.bind,
    waitUntil,
    unvisited: sharedPlatform,
    hasDb: o.hasDb,
    own: o.queue,
    report: (error, ctx) =>
      inBackground(
        ctx.platform,
        () =>
          telling(() =>
            o.hooks?.handleError?.({ error, ctx, status: 500, where: 'job', job: ctx.job }),
          ),
        (e) => logError(ctx.platform, 'handleError failed', e),
      ),
    dev: o.dev,
  })
}

/** A variable for the cron path's secret: the platform's binding, else the process environment. */
export const envReader =
  (platform: unknown) =>
  (name: string): unknown =>
    platformEnv(platform)?.[name] ?? readEnv(name)
