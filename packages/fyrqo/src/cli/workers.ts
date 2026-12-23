import {
  CACHE_STORE_DRIVER,
  JOBS_CRON_SECRET_ENV,
  JOBS_DRIVER,
  KV_DRIVER,
  REALTIME_TRANSPORTS,
  SQLITE_PATH,
} from '#config/defaults'
import type { ResolvedConfig } from './config.ts'

/**
 * What the app keeps in one process's memory (RFC 0026), written to `serve.json` as `perProcess`: the TypeScript
 * server says so when it starts more than one worker. `uses` tells whether a route's source names something.
 */
export function perProcessState(
  config: ResolvedConfig,
  uses: (needle: string) => boolean,
  channels: number,
  jobs = 0,
): string[] {
  const app = config.app
  const local = (store: { driver: string; path?: string } | undefined) =>
    !store ||
    store.driver === 'memory' ||
    (store.driver === 'sqlite' &&
      (!store.path ||
        store.path === SQLITE_PATH ||
        store.path.startsWith('file::memory:') ||
        /[?&]mode=memory(?:&|$)/.test(store.path)))
  const memoryKv =
    !config.rustDrivers?.some((d) => d.store === 'kv') &&
    local(app.data?.kv ?? { driver: KV_DRIVER })
  const out: string[] = []
  const store = app.cache?.store
  // `undefined`: the app's own store, shared or not as it says.
  const driver =
    store === undefined ? CACHE_STORE_DRIVER : 'driver' in store ? store.driver : undefined
  if (driver === 'memory' && uses('revalidate')) out.push('cache')
  if (memoryKv && (uses('.kv') || app.session?.store === 'kv')) out.push('kv')
  if (memoryKv && (Object.keys(app.rateLimit ?? {}).length > 0 || uses('rateLimit')))
    out.push('rateLimit')
  if (channels > 0) {
    out.push('channels')
    if ((app.realtime?.transports ?? REALTIME_TRANSPORTS).includes('sse')) out.push('sse')
  }
  if (
    jobs > 0 &&
    ((app.jobs?.driver ?? JOBS_DRIVER) === 'memory' ||
      (app.jobs?.driver === 'database' && local(app.data?.db)))
  )
    out.push('jobs')
  return out
}

/** Hosts that scale by starting more instances, where `workers`, `reserve` and `queue` don't apply. */
const SERVERLESS = ['cloudflare', 'vercel', 'netlify', 'aws-lambda']

/** The serverless host the build is for (`cloudflare`, `vercel`…), if it is for one. */
export function serverlessHost(config: Pick<ResolvedConfig, 'adapter'>): string | undefined {
  const name = config.adapter?.name ?? ''
  return SERVERLESS.find((h) => name === `fyrqo/adapters/${h}`)
}

/** The note for a serverless adapter with one of the capacity options set; the build goes on. */
export function serverlessNote(config: ResolvedConfig): string | undefined {
  const host = serverlessHost(config)
  if (!host) return undefined
  const set = (['workers', 'reserve', 'queue'] as const).filter(
    (k) => config.server[k] !== undefined,
  )
  if (set.length === 0) return undefined
  return `[fyrqo] server.${set.join(', server.')}: ${host} runs more instances under load by itself, so ${set.length > 1 ? 'these do' : 'this does'} nothing there.`
}

/**
 * What a serverless host does with the app's jobs, said at build time (the build goes on): where nothing runs
 * between requests, a sent job runs after its request, and schedules need the host's scheduler.
 */
export function serverlessJobsNotes(
  config: Pick<ResolvedConfig, 'adapter' | 'app'>,
  jobs: number,
): string[] {
  const host = serverlessHost(config)
  if (!host || jobs === 0) return []
  const driver = config.app.jobs?.driver ?? JOBS_DRIVER
  const notes: string[] = []
  if (driver === 'memory')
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
