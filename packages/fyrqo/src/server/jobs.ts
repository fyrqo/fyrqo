/**
 * The jobs of an app, as the handler holds them (RFC 0023). The `#jobs` code reaches the server bundle only through
 * the generated entry, which passes `jobsHost` when the app has a `src/jobs` module: an app without jobs bundles none.
 */
import { readEnv } from '#config'
import type { Database, DataOptions, FileStore, KvStore } from '#data'
import type { Job, JobContext, Jobs, JobsConfig, JobsHost, jobsHost } from '#jobs'
import { waitUntil } from './cache.ts'
import { platformEnv } from './platform.ts'

/** What the generated entry passes: the job modules' default exports, and the code that runs them. */
export interface AppJobs {
  modules: Record<string, Job>
  host: typeof jobsHost
}

const none = (): Promise<never> =>
  Promise.reject(new Error('[fyrqo] ctx.jobs: this app has no jobs (a module in src/jobs/)'))

/** `ctx.jobs` of an app without jobs: sending says so. */
export const noJobs: Jobs = { send: none, failed: async () => [], retry: async () => false }

/** The jobs host of an app, or `undefined` when it has none. */
export function appJobs(o: {
  jobs: AppJobs | undefined
  options: JobsConfig | undefined
  data: { kv: KvStore; db: Database; files: FileStore }
  dataOptions: DataOptions | undefined
  bindings: () => Record<string, unknown> | undefined
  bind: (platform: unknown) => void
  report: (error: unknown, ctx: JobContext) => void
  dev: boolean
}): JobsHost | undefined {
  if (!o.jobs) return undefined
  return o.jobs.host({
    jobs: o.jobs.modules,
    options: o.options,
    data: o.data,
    bindings: o.bindings,
    bind: o.bind,
    waitUntil,
    hasDb: o.dataOptions?.db !== undefined,
    report: o.report,
    dev: o.dev,
  })
}

/** A variable for the cron path's secret: the platform's binding, else the process environment. */
export const envReader =
  (platform: unknown) =>
  (name: string): unknown =>
    platformEnv(platform)?.[name] ?? readEnv(name)
