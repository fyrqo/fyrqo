/**
 * Jobs on Cloudflare Workers (RFC 0023): the app's schedules become a cron trigger, which fires every minute when the
 * jobs wait in a database or in a queue of the app's own. With the `cloudflare-queues` driver, the queue gets a producer
 * and a consumer in the generated Wrangler config. The Worker's `scheduled` and `queue` handlers hand them to Fyrqo,
 * next to the app's own handlers of `src/worker.ts`.
 */
import { JOB_ATTEMPTS, JOBS_QUEUE_BINDING } from '#config/defaults'
import { isRecord, records } from '#config/guards'
import { builtJobs, hostCrons, jobsManifest, parseCron } from '#jobs'
import type { WranglerConfig } from './config.ts'

/** What the Worker does for the jobs: the cron that ticks them, and the queue it consumes. */
export interface WorkerJobs {
  crons: string[]
  queue?: { name: string; binding: string; retries: number }
}

/** Cloudflare's most retries of a message. */
const MAX_RETRIES = 100

/** The producer the app's own config has for `binding`, if any: its queue's name. */
function boundQueue(config: WranglerConfig, binding: string): string | undefined {
  const queues = isRecord(config.queues) ? config.queues : {}
  const producer = records(queues.producers).find((p) => p.binding === binding)
  return typeof producer?.queue === 'string' ? producer.queue : undefined
}

/** The jobs of the built server (`serverEntry`), as the Worker runs them; `undefined` when the app has none. */
export async function workerJobs(
  serverEntry: string,
  app: WranglerConfig,
  name: string,
  warn: (m: string) => void,
): Promise<WorkerJobs | undefined> {
  const jobs = await builtJobs(serverEntry)
  if (Object.keys(jobs).length === 0) return undefined
  const manifest = jobsManifest(jobs, Date.now(), warn)
  const mod: { options?: { jobs?: unknown }; drivers?: unknown } = await import(serverEntry)
  const options = isRecord(mod.options?.jobs) ? mod.options.jobs : {}
  const own = isRecord(mod.drivers) && mod.drivers.queue !== undefined
  // A retry or a delayed job waits in these until somebody looks. Cloudflare's queue brings its messages itself, and
  // what one isolate has in memory no later call finds.
  const crons = hostCrons(manifest, own || options.driver === 'database')
  if (own || options.driver !== 'cloudflare-queues') return { crons }
  const binding = typeof options.binding === 'string' ? options.binding : JOBS_QUEUE_BINDING
  const queue =
    boundQueue(app, binding) ?? (typeof options.queue === 'string' ? options.queue : `${name}-jobs`)
  // Fyrqo retries a failed run itself (`message.retry` after the job's backoff): Cloudflare must keep the message
  // for the job with the most attempts.
  const attempts = Math.max(
    JOB_ATTEMPTS,
    ...Object.values(manifest.jobs ?? {}).map((j) => j.attempts),
  )
  return { crons, queue: { name: queue, binding, retries: Math.min(MAX_RETRIES, attempts) } }
}

// When a cron fires, however it is written: `*/1` is every minute too. One that only Cloudflare can read stays its text.
function times(cron: string): string {
  try {
    const { minute, hour, day, month, weekday } = parseCron(cron)
    return JSON.stringify([minute, hour, day, month, weekday])
  } catch {
    return cron
  }
}

/** The crons of `list` that fire at other times than all of `known`. */
const besides = (list: readonly string[], known: readonly string[]): string[] => {
  const taken = new Set(known.map(times))
  return list.filter((cron) => !taken.has(times(cron)))
}

/**
 * The config with what the jobs need: their cron next to the app's own, the queue's producer and consumer unless
 * the app's config has them. Returned too: the crons Fyrqo added, which the app's `scheduled` handler doesn't get, and
 * the app's own (`others`), which leave the schedules to the jobs' one.
 */
export function addJobs(
  config: WranglerConfig,
  jobs: WorkerJobs,
): { config: WranglerConfig; added: string[]; others: string[]; notes: string[] } {
  const out: WranglerConfig = { ...config }
  const notes: string[] = []
  const triggers = isRecord(config.triggers) ? config.triggers : {}
  const own = Array.isArray(triggers.crons)
    ? triggers.crons.filter((c) => typeof c === 'string')
    : []
  const added = besides(jobs.crons, own)
  if (added.length > 0) {
    out.triggers = { ...triggers, crons: [...own, ...added] }
    notes.push(`cron trigger for the jobs: ${added.join(', ')}`)
  }
  if (jobs.queue) {
    const { name, binding, retries } = jobs.queue
    const queues = isRecord(config.queues) ? config.queues : {}
    const producers = records(queues.producers)
    const consumers = records(queues.consumers)
    const next = { ...queues }
    if (!producers.some((p) => p.binding === binding))
      next.producers = [...producers, { binding, queue: name }]
    if (!consumers.some((c) => c.queue === name))
      next.consumers = [...consumers, { queue: name, max_retries: retries }]
    out.queues = next
    notes.push(`jobs queue "${name}" (create it once: wrangler queues create ${name})`)
  }
  return { config: out, added, others: besides(own, jobs.crons), notes }
}
