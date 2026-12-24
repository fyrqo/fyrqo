/**
 * The jobs of an app, as the handler holds them (RFC 0023), and what it sends to its channels (RFC 0045). The code of
 * both reaches the server bundle only through the generated entry, which passes `jobsHost` when the app has a
 * `src/jobs` module, and `channelSenders` when it has a `src/channels` one: an app without them bundles none.
 */
import { readEnv } from '#config'
import { logError } from '#config/log'
import type { Data, PubSub } from '#data'
import type { Job, JobQueue, Jobs, JobsHost, jobsHost } from '#jobs'
import { noChannels, type ServerChannels } from '#realtime/senders'
import type { App } from './app-types.ts'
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

/** What `ctx.channels` is, by the platform of the request or the job. */
export function appChannels(
  app: App,
  pubsub: () => PubSub | undefined,
): (platform: unknown) => ServerChannels {
  const { channels, senders, channelsHost: host } = app
  if (!channels || !senders) return () => noChannels
  const check = app.checkResponse !== undefined
  return senders({ channels, pubsub, env: platformEnv, waitUntil, host, check })
}

/** The jobs host of an app, or `undefined` when it has none. */
export function appJobs(o: {
  app: App
  data: Data
  /** `data.db` or `drivers.db` is set. */
  hasDb: boolean
  /** `drivers.queue`, if the app has one. */
  queue: (() => JobQueue) | undefined
  bindings: () => Record<string, unknown> | undefined
  bind: (platform: unknown) => void
  channels: (platform: unknown) => ServerChannels
  dev: boolean
}): JobsHost | undefined {
  const { jobs, options, hooks } = o.app
  if (!jobs) return undefined
  return jobs.host({
    jobs: jobs.modules,
    names: jobs.names,
    others: jobs.others,
    options: options?.jobs,
    data: o.data,
    bindings: o.bindings,
    bind: o.bind,
    waitUntil,
    unvisited: sharedPlatform,
    hasDb: o.hasDb,
    own: o.queue,
    channels: o.channels,
    report: (error, ctx) =>
      inBackground(
        ctx.platform,
        () =>
          telling(() =>
            hooks?.handleError?.({ error, ctx, status: 500, where: 'job', job: ctx.job }),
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
