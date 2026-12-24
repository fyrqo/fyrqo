/**
 * The `cloudflare-queues` driver: jobs go to the Worker's own queue (its producer binding), and the queue's consumer
 * (the generated `queue` handler) runs them. Cloudflare keeps the retries' delays; the dead letters and the schedule
 * locks are kept in `store` (the `database` driver on `ctx.db` when `data.db` is set, else this isolate's memory).
 */
import { JOBS_MAX_FAILED } from '#config/defaults'
import { JOBS_KEY_PREFIX, JOBS_LEASE_MARGIN, JOBS_LOCK_TTL } from '#config/defaults-jobs'
import type { KvStore } from '#data'
import type { JobRecord } from '#spec'
import { isShared, type JobQueue, markLocal, scopedKey } from './queue.ts'
import { refused, runAll } from './runner.ts'
import type { JobsRuntime } from './runtime.ts'

/** A Queues producer binding (`env.FYRQO_JOBS_QUEUE`). */
interface QueueBinding {
  send(body: unknown, options?: { delaySeconds?: number; contentType?: string }): Promise<unknown>
}

/** One message of a batch, as Workers hands it to `queue()`. */
export interface QueueMessage {
  readonly id: string
  /** When it was sent. */
  readonly timestamp: Date
  readonly body: unknown
  /** Deliveries so far, this one included (from 1). */
  readonly attempts: number
  ack(): void
  retry(options?: { delaySeconds?: number }): void
}

/** What Workers passes to `queue(batch, env, ctx)`. */
export interface QueueBatch {
  readonly queue: string
  readonly messages: readonly QueueMessage[]
}

/** The longest delay Cloudflare Queues takes, in seconds (12 hours). */
const MAX_DELAY_SECONDS = 43_200

/** How long one call of a consumer may take (15 minutes): Cloudflare ends it then, and its runs with it. */
const CONSUMER_MS = 900_000

/** A message that comes this much before its time is no early one: two machines' clocks differ a little. */
const CLOCKS_MS = 1000

const seconds = (ms: number): number =>
  Math.min(MAX_DELAY_SECONDS, Math.max(0, Math.ceil(ms / 1000)))

/**
 * The runs that a message has brought, this one included: its deliveries, without those before the job was due. It
 * comes back from such a one when no new message could be sent in its place.
 */
function runsOf({ attempts, timestamp }: QueueMessage, runAt: number): number {
  const waited = runAt - CLOCKS_MS - timestamp.getTime()
  const early = Math.ceil(waited / (MAX_DELAY_SECONDS * 1000)) - 1
  return Math.max(1, attempts - Math.max(0, early))
}

const isQueue = (v: unknown): v is QueueBinding =>
  typeof v === 'object' && v !== null && typeof Reflect.get(v, 'send') === 'function'

/** A message body that is a job record (what this driver sends). */
function recordOf(body: unknown): JobRecord | undefined {
  if (typeof body !== 'object' || body === null) return undefined
  const id: unknown = Reflect.get(body, 'id')
  const name: unknown = Reflect.get(body, 'name')
  if (typeof id !== 'string' || typeof name !== 'string') return undefined
  const num = (k: string): number => {
    const v: unknown = Reflect.get(body, k)
    return typeof v === 'number' ? v : 0
  }
  const job: JobRecord = {
    id,
    name,
    attempts: num('attempts'),
    runAt: num('runAt'),
    createdAt: num('createdAt'),
  }
  const payload: unknown = Reflect.get(body, 'payload')
  if (payload !== undefined) job.payload = payload
  for (const k of ['key', 'requestId'] as const) {
    const v: unknown = Reflect.get(body, k)
    if (typeof v === 'string') job[k] = v
  }
  return job
}

/** The `cloudflare-queues` driver: a queue whose runs report to the batch's messages. */
export interface CloudflareQueue extends JobQueue {
  /** The message a job of the running batch came in, so its outcome acks or retries it. */
  settle(id: string, message: QueueMessage, job: JobRecord): void
  /** Sends a job in a new message, due at its `runAt`, in place of the one it came in. `attempts`: the runs it had. */
  again(job: JobRecord): Promise<void>
}

/** The `cloudflare-queues` driver over the producer binding `binding` of the Worker's `env`. */
export function cloudflareQueue(options: {
  bindings: () => Record<string, unknown> | undefined
  binding: string
  store: JobQueue
  kv: KvStore
}): CloudflareQueue {
  const { store, kv } = options
  /** The messages of the batch being run, by job id: how a run's outcome reaches its message. */
  const inFlight = new Map<string, { message: QueueMessage; job: JobRecord }>()
  const producer = (): QueueBinding => {
    const b = options.bindings()?.[options.binding]
    if (!isQueue(b))
      throw new Error(
        `[fyrqo] jobs.driver cloudflare-queues: no queue producer bound as "${options.binding}" (wrangler config: queues.producers, or jobs.binding)`,
      )
    return b
  }
  const unkey = async (job: JobRecord): Promise<void> => {
    if (job.key !== undefined) await kv.delete(JOBS_KEY_PREFIX + scopedKey(job.name, job.key))
  }
  /** Queues has no lookup: the key's job is remembered in `ctx.kv` until it finishes (eventually consistent). */
  const remember = async (job: JobRecord): Promise<void> => {
    if (job.key !== undefined)
      await kv.set(JOBS_KEY_PREFIX + scopedKey(job.name, job.key), job.id, {
        ttl: JOBS_LOCK_TTL / 1000,
      })
  }
  const send = async (job: JobRecord): Promise<void> => {
    await producer().send(job, {
      contentType: 'json',
      delaySeconds: seconds(job.runAt - Date.now()),
    })
  }
  const queue: CloudflareQueue = {
    settle(id, message, job) {
      inFlight.set(id, { message, job })
    },
    async again(job) {
      // Its key lasts a day, and a message half of one: it is still remembered when the job comes again.
      await remember(job)
      await send(job)
      inFlight.get(job.id)?.message.ack()
      inFlight.delete(job.id)
    },
    async push(job) {
      if (job.key !== undefined) {
        const held = await kv.get<string>(JOBS_KEY_PREFIX + scopedKey(job.name, job.key))
        if (typeof held === 'string') return held
        await remember(job)
      }
      try {
        await send(job)
      } catch (e) {
        if (
          job.key !== undefined &&
          (await kv.get(JOBS_KEY_PREFIX + scopedKey(job.name, job.key))) === job.id
        )
          await unkey(job)
        throw e
      }
      return job.id
    },
    // Cloudflare pushes batches to the consumer: there is nothing to poll.
    claim: async () => [],
    async complete(id) {
      const held = inFlight.get(id)
      if (!held) return
      held.message.ack()
      await unkey(held.job)
      inFlight.delete(id)
    },
    async fail(job, error, runAt, now) {
      if (runAt !== null && runAt - now > MAX_DELAY_SECONDS * 1000)
        return queue.again({ ...job, runAt })
      const held = inFlight.get(job.id)
      if (runAt === null) {
        const { key: _key, ...rest } = job
        await store.push(rest)
        await store.fail(rest, error, null, now)
        held?.message.ack()
        await unkey(job)
      } else held?.message.retry({ delaySeconds: seconds(runAt - now) })
      inFlight.delete(job.id)
    },
    async release(jobs) {
      for (const job of jobs) {
        const delaySeconds = seconds(job.runAt - Date.now())
        inFlight.get(job.id)?.message.retry({ delaySeconds })
        inFlight.delete(job.id)
      }
    },
    failed: (limit) => store.failed(limit),
    async retry(id, now) {
      const dead = (await store.failed(JOBS_MAX_FAILED)).find((j) => j.id === id)
      if (!dead || !(await store.retry(id, now))) return false
      await store.complete(id)
      const { error: _error, failedAt: _failedAt, ...rest } = dead
      await producer().send({ ...rest, attempts: 0, runAt: now }, { contentType: 'json' })
      return true
    },
    async unlock(key, until) {
      await store.unlock?.(key, until)
    },
    lock: (key, now, until) => store.lock(key, now, until),
  }
  if (!isShared(store)) markLocal(queue)
  return queue
}

/**
 * Runs a batch of the jobs queue (the Worker's `queue` handler), each job's `concurrency` at a time: each message is a
 * job, its attempt the runs it had before and Cloudflare's count. A run that fails is retried by Cloudflare after the
 * job's backoff; its last failure becomes a dead letter. A job that is not due yet, its delay being longer than
 * Cloudflare holds a message, is sent again, and so is one that this call has no time for.
 */
export async function consume(
  rt: JobsRuntime,
  queue: CloudflareQueue,
  batch: QueueBatch,
  platform: unknown,
): Promise<void> {
  const started = Date.now()
  const due: JobRecord[] = []
  const early: JobRecord[] = []
  for (const message of batch.messages) {
    const job = recordOf(message.body)
    if (!job) {
      console.error(`[fyrqo] jobs: message ${message.id} of ${batch.queue} is not a job; dropped`)
      message.ack()
      continue
    }
    queue.settle(job.id, message, job)
    if (job.runAt - started > CLOCKS_MS) early.push(job)
    else due.push({ ...job, attempts: job.attempts + runsOf(message, job.runAt) })
  }
  const again = (jobs: readonly JobRecord[]): Promise<unknown> =>
    Promise.all(jobs.map((job) => queue.again(job).catch(refused(job))))
  const [left] = await Promise.all([
    runAll(rt, due, platform, started + CONSUMER_MS - JOBS_LEASE_MARGIN),
    again(early),
  ])
  // This time was no run of theirs.
  await again(left.map((job) => ({ ...job, attempts: job.attempts - 1 })))
  // Of these nothing could be noted. A message that nobody answers for is gone with its batch.
  await queue.release([...due, ...early])
}
