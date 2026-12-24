import { JOBS_DRIVER } from '#config/defaults'
import { JOBS_CRON_SECRET_ENV } from '#config/defaults-jobs'
import type { ResolvedConfig } from './config.ts'

/** Hosts that scale by starting more instances, where `workers`, `reserve`, `queue` and the limits don't apply. */
const SERVERLESS = ['cloudflare', 'vercel', 'netlify', 'aws-lambda']

/** The serverless host the build is for (`cloudflare`, `vercel`…), if it is for one. */
export function serverlessHost(config: Pick<ResolvedConfig, 'adapter'>): string | undefined {
  const name = config.adapter?.name ?? ''
  return SERVERLESS.find((h) => name === `fyrqo/adapters/${h}`)
}

/** The note for a serverless adapter with one of the capacity options set; the build goes on. */
export function serverlessNote(
  config: Pick<ResolvedConfig, 'adapter' | 'server'>,
): string | undefined {
  const host = serverlessHost(config)
  if (!host) return undefined
  const { server } = config
  const set = [
    ...(['workers', 'reserve', 'queue'] as const).filter((k) => server[k] !== undefined),
    ...(['requests', 'connections'] as const)
      .filter((k) => server.limits?.[k] !== undefined)
      .map((k) => `limits.${k}`),
  ]
  if (set.length === 0) return undefined
  return `[fyrqo] server.${set.join(', server.')}: ${host} runs more instances under load by itself, so ${set.length > 1 ? 'these do' : 'this does'} nothing there.`
}

/** Serverless hosts without a place that keeps a channel's connections. Cloudflare has Durable Objects. */
const NO_CHANNELS = ['vercel', 'netlify', 'aws-lambda']

/** The host the build is for, when that keeps no connections: `ctx.channels` names it. */
export function channelsHost(config: Pick<ResolvedConfig, 'adapter'>): string | undefined {
  const host = serverlessHost(config)
  return host && NO_CHANNELS.includes(host) ? host : undefined
}

/** The note for an app with realtime channels on a host that has none, said at build time (the build goes on). */
export function serverlessChannelsNote(
  config: Pick<ResolvedConfig, 'adapter'>,
  channels: readonly string[],
): string | undefined {
  const host = channelsHost(config)
  if (!host || channels.length === 0) return undefined
  return `[fyrqo] channels: ${channels.join(', ')} will not work on ${host}. A function there ends with its answer, and the next message reaches another one. Hosts that have channels: https://www.fyrqo.com/docs/realtime#where-channels-run`
}

/**
 * What a serverless host does with the app's jobs, said at build time (the build goes on): where nothing runs
 * between requests, a sent job runs after its request, and schedules need the host's scheduler.
 */
export function serverlessJobsNotes(
  config: Pick<ResolvedConfig, 'adapter' | 'app'>,
  jobs: number,
  /** The app has a queue of its own (`drivers.queue`). */
  own = false,
): string[] {
  const host = serverlessHost(config)
  if (!host || jobs === 0) return []
  const driver = config.app.jobs?.driver ?? JOBS_DRIVER
  const notes: string[] = []
  if (driver === 'memory' && !own)
    notes.push(
      `[fyrqo] jobs: the memory driver on ${host} keeps a queued job in one instance's memory: a retry or a delayed job is lost when the instance stops${host === 'cloudflare' ? '' : ', and a scheduled run whose call comes late is left out'}. jobs.driver 'database' keeps them${host === 'cloudflare' ? ", and 'cloudflare-queues' uses the Worker's queue" : ''}.`,
    )
  if (host === 'vercel')
    notes.push(
      `[fyrqo] jobs: the build schedules /_fyrqo/jobs/cron every minute for delayed jobs and retries. Set ${JOBS_CRON_SECRET_ENV} and use a plan that supports that cadence.`,
    )
  if (host === 'aws-lambda')
    notes.push(
      '[fyrqo] jobs: deploy the generated jobs-schedule.json for scheduled and delayed jobs and retries.',
    )
  return notes
}
