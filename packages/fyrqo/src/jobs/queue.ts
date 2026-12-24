/**
 * The job queue interface every driver implements (RFC 0023: Fyrqo ships interfaces and the built-in memory and
 * database drivers; a queue product's driver is its own project's), and the memory driver.
 */
import { JOBS_MAX_FAILED, JOBS_MAX_QUEUED } from '#config/defaults'
import { JOBS_QUEUE_TIMEOUT } from '#config/defaults-jobs'
import type { JobRecord } from '#spec'

export type { JobRecord } from '#spec'

/**
 * Where jobs wait. At least once: a job is claimed for a while (`lease`), and one whose worker never finished it is
 * claimed again once that has passed. `claim` counts the attempt, so a job that kills its worker still runs out.
 */
export interface JobQueue {
  /** Adds a job. With a `key`, the id of the waiting or running job with that key when there is one. */
  push(job: JobRecord): Promise<string>
  /** Takes up to `limit` jobs of `name` due at `now`, holding them until `until`; their `attempts` counts this run. */
  claim(name: string, limit: number, now: number, until: number): Promise<JobRecord[]>
  /** A run that succeeded: the job is gone. */
  complete(id: string): Promise<void>
  /**
   * A run that failed at `now`: back in the queue at `runAt`, or (`null`) a dead letter. Nothing changes when a later
   * run holds the job by now, one with more `attempts`: a call that was not answered in time comes again.
   */
  fail(job: JobRecord, error: string, runAt: number | null, now: number): Promise<void>
  /** Claimed jobs this worker gives back unrun (a stop past its grace period): due now, the attempt not counted. */
  release(jobs: readonly JobRecord[]): Promise<void>
  /** The dead letters, newest first. */
  failed(limit: number): Promise<JobRecord[]>
  /** A dead letter queued again, due now, its attempts from zero. False when there is none with that id. */
  retry(id: string, now: number): Promise<boolean>
  /** Takes `key` until `until` (ms): true for the first caller only. One run per schedule tick across instances. */
  lock(key: string, now: number, until: number): Promise<boolean>
  /** Undo a schedule reservation when storing its job failed. */
  unlock?(key: string, until: number): Promise<void>
  /** How many jobs of each name are due at `now` and not held: the log tells of those that no build knows any more. */
  names?(now: number): Promise<{ name: string; jobs: number }[]>
  /**
   * For the metrics: how many jobs of each name are due at `now` and have not ended (one that runs is still in the
   * queue), and how many are dead letters. Asked at each scrape, so it should not read every job. Without it, or with
   * `undefined`, the metrics leave the two numbers out.
   */
  counts?(now: number): Promise<QueueCounts[] | undefined>
}

/** The jobs of one name in a queue. */
export interface QueueCounts {
  name: string
  waiting: number
  dead: number
}

/** The queues that only this process sees. */
const local = new WeakSet<JobQueue>()

/** Notes that only this process sees `queue`: its locks say nothing to the app's other instances. */
export function markLocal(queue: JobQueue): void {
  local.add(queue)
}

/** The queues that stand for another one: made on first use, or with a limit. */
const later = new WeakMap<JobQueue, () => JobQueue>()

/** Whether all instances of the app see the locks of `queue`. A queue of the app's own has to see to that (`lock`). */
export function isShared(queue: JobQueue): boolean {
  const own = later.get(queue)
  return own ? isShared(own()) : !local.has(queue)
}

/** A queue looked up on each call: the app's own may need the host's bindings, which come with the first request. */
export function deferredQueue(get: () => JobQueue): JobQueue {
  const queue: JobQueue = {
    push: async (job) => get().push(job),
    claim: async (name, limit, now, until) => get().claim(name, limit, now, until),
    complete: async (id) => get().complete(id),
    fail: async (job, error, runAt, now) => get().fail(job, error, runAt, now),
    release: async (jobs) => get().release(jobs),
    failed: async (limit) => get().failed(limit),
    retry: async (id, now) => get().retry(id, now),
    lock: async (key, now, until) => get().lock(key, now, until),
    unlock: async (key, until) => get().unlock?.(key, until),
    names: async (now) => get().names?.(now) ?? [],
    counts: async (now) => get().counts?.(now),
  }
  later.set(queue, get)
  return queue
}

/** What `asked` gives, if it comes in time. `late` gets what comes after that. */
async function inTime<T>(asked: Promise<T>, late: (answer: T) => unknown = () => {}): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      asked.then(late).catch(() => {})
      reject(new Error(`the queue did not answer in ${JOBS_QUEUE_TIMEOUT / 1000} s`))
    }, JOBS_QUEUE_TIMEOUT)
  })
  try {
    return await Promise.race([asked, limit])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * `queue`, whose calls fail when no answer comes. A database that fails over can lose a statement without a word, and
 * whoever waits for its answer would stand still for good: all jobs of the server. What is taken too late goes back.
 */
export function limited(queue: JobQueue): JobQueue {
  if (local.has(queue)) return queue
  const out: JobQueue = {
    push: async (job) => inTime(queue.push(job)),
    claim: async (name, limit, now, until) =>
      inTime(queue.claim(name, limit, now, until), (jobs) =>
        // Past its lease a job may be another worker's.
        jobs.length > 0 && Date.now() < until ? queue.release(jobs) : undefined,
      ),
    complete: async (id) => inTime(queue.complete(id)),
    fail: async (job, error, runAt, now) => inTime(queue.fail(job, error, runAt, now)),
    release: async (jobs) => inTime(queue.release(jobs)),
    failed: async (limit) => inTime(queue.failed(limit)),
    retry: async (id, now) => inTime(queue.retry(id, now)),
    lock: async (key, now, until) =>
      inTime(queue.lock(key, now, until), (got) => (got ? queue.unlock?.(key, until) : undefined)),
    unlock: async (key, until) => inTime(Promise.resolve(queue.unlock?.(key, until))),
    names: async (now) => inTime(Promise.resolve(queue.names?.(now) ?? [])),
    counts: async (now) => inTime(Promise.resolve(queue.counts?.(now))),
  }
  later.set(out, () => queue)
  return out
}

/** Encode both names unambiguously, using the same representation on both runtimes. */
export const scopedKey = (name: string, key: string): string => `${JSON.stringify(name)}:${key}`

/** What an app's jobs are called in the queue, by their own names: those that have another name there. */
export type QueueNames = Readonly<Record<string, string>>

/**
 * `queue`, where the jobs in `names` have another name: apps with one queue can each have a job `cleanup`, and each
 * takes its own and has its own locks. What waits there as `cleanup`, from before, is `/cleanup` here: nobody knows
 * whose it is, and no job is called so. `others` are the jobs of the other apps, by their names there.
 */
export function renamed(
  queue: JobQueue,
  names: QueueNames = {},
  others: readonly string[] = [],
): JobQueue {
  if (others.length === 0 && Object.keys(names).length === 0) return queue
  const there = new Map(
    Object.entries(names).flatMap(([name, inQueue]): [string, string][] => [
      [name, inQueue],
      [`/${name}`, name],
    ]),
  )
  const here = new Map([...there].map(([name, inQueue]) => [inQueue, name]))
  const sent = (job: JobRecord): JobRecord => ({ ...job, name: there.get(job.name) ?? job.name })
  const taken = (job: JobRecord): JobRecord => ({ ...job, name: here.get(job.name) ?? job.name })
  /** The key of a schedule's lock is `<name>@<tick>`. */
  const lock = (key: string): string =>
    key.replace(/^[^@]+(?=@)/, (name) => there.get(name) ?? name)
  const out: JobQueue = {
    push: async (job) => queue.push(sent(job)),
    claim: async (name, limit, now, until) =>
      (await queue.claim(there.get(name) ?? name, limit, now, until)).map(taken),
    complete: async (id) => queue.complete(id),
    fail: async (job, error, runAt, now) => queue.fail(sent(job), error, runAt, now),
    release: async (jobs) => queue.release(jobs.map(sent)),
    failed: async (limit) => (await queue.failed(limit)).map(taken),
    retry: async (id, now) => queue.retry(id, now),
    lock: async (key, now, until) => queue.lock(lock(key), now, until),
    unlock: async (key, until) => queue.unlock?.(lock(key), until),
    names: async (now) =>
      ((await queue.names?.(now)) ?? [])
        .filter(({ name }) => !others.includes(name))
        .map(({ name, jobs }) => ({ name: here.get(name) ?? name, jobs })),
    counts: async (now) =>
      (await queue.counts?.(now))
        ?.filter(({ name }) => !others.includes(name))
        .map((count) => ({ ...count, name: here.get(count.name) ?? count.name })),
  }
  later.set(out, () => queue)
  return out
}

/** Options of the memory driver. */
export interface MemoryQueueOptions {
  /** Jobs it holds; past it, `push` throws. Default 10 000. */
  maxQueued?: number
  /** Dead letters it keeps, newest first. Default 1000. */
  maxFailed?: number
}

interface Held {
  job: JobRecord
  /** Claimed until (ms); 0 while waiting. */
  until: number
}

/** Jobs in this process's memory: for development and tests, lost on restart. Bounded (RFC 0017). */
export function memoryQueue(options: MemoryQueueOptions = {}): JobQueue {
  const maxQueued = options.maxQueued ?? JOBS_MAX_QUEUED
  const maxFailed = options.maxFailed ?? JOBS_MAX_FAILED
  const jobs = new Map<string, Held>()
  const keys = new Map<string, string>()
  const dead: JobRecord[] = []
  const locks = new Map<string, number>()
  const unkey = (job: JobRecord): void => {
    if (job.key !== undefined && keys.get(scopedKey(job.name, job.key)) === job.id)
      keys.delete(scopedKey(job.name, job.key))
  }
  const queue: JobQueue = {
    async push(job) {
      const held = job.key === undefined ? undefined : keys.get(scopedKey(job.name, job.key))
      if (held !== undefined) return held
      if (jobs.size >= maxQueued)
        throw new Error(
          `[fyrqo] jobs: the memory queue holds ${maxQueued} jobs (jobs.maxQueued); ${job.name} was not queued`,
        )
      jobs.set(job.id, { job: { ...job }, until: 0 })
      if (job.key !== undefined) keys.set(scopedKey(job.name, job.key), job.id)
      return job.id
    },
    async claim(name, limit, now, until) {
      const due: Held[] = []
      for (const h of jobs.values())
        if (h.job.name === name && h.job.runAt <= now && h.until <= now) due.push(h)
      due.sort((a, b) => a.job.runAt - b.job.runAt)
      return due.slice(0, limit).map((h) => {
        h.until = until
        h.job.attempts += 1
        return { ...h.job }
      })
    },
    async complete(id) {
      const h = jobs.get(id)
      if (!h) return
      jobs.delete(id)
      unkey(h.job)
    },
    async fail(job, error, runAt, now) {
      const h = jobs.get(job.id)
      if (!h || h.job.attempts > job.attempts) return
      if (runAt !== null) {
        h.job = { ...h.job, error, runAt }
        h.until = 0
        return
      }
      jobs.delete(job.id)
      unkey(h.job)
      const { key: _key, ...rest } = h.job
      dead.unshift({ ...rest, error, failedAt: now })
      if (dead.length > maxFailed) dead.length = maxFailed
    },
    async release(released) {
      for (const job of released) {
        const h = jobs.get(job.id)
        if (!h || h.job.attempts !== job.attempts) continue
        h.until = 0
        h.job.attempts = Math.max(0, h.job.attempts - 1)
      }
    },
    async failed(limit) {
      return dead.slice(0, limit).map((j) => ({ ...j }))
    },
    async retry(id, now) {
      const i = dead.findIndex((j) => j.id === id)
      const job = dead[i]
      if (!job) return false
      dead.splice(i, 1)
      const { error: _error, failedAt: _failedAt, ...rest } = job
      jobs.set(id, { job: { ...rest, attempts: 0, runAt: now }, until: 0 })
      return true
    },
    async counts(now) {
      const names = new Map<string, QueueCounts>()
      const of = (name: string): QueueCounts => {
        const count = names.get(name) ?? { name, waiting: 0, dead: 0 }
        names.set(name, count)
        return count
      }
      for (const { job } of jobs.values()) if (job.runAt <= now) of(job.name).waiting++
      for (const job of dead) of(job.name).dead++
      return [...names.values()]
    },
    async unlock(key, until) {
      if (locks.get(key) === until) locks.delete(key)
    },
    async lock(key, now, until) {
      for (const [k, t] of locks) if (t <= now) locks.delete(k)
      if (locks.has(key)) return false
      locks.set(key, until)
      return true
    },
  }
  markLocal(queue)
  return queue
}
