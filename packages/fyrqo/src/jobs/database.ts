/**
 * The `database` driver: jobs in a table of any `Database` (`ctx.db`: SQLite, D1, or the app's own driver), safe for
 * several workers and instances. A job is claimed with a conditional update, so two workers never take the same run.
 */
import { JOBS_QUEUE_TIMEOUT } from '#config/defaults-jobs'
import { SharedRun, shared } from '#config/shared-run'
import type { Database } from '#data'
import type { JobRecord } from '#spec'
import { type JobQueue, type QueueCounts, scopedKey } from './queue.ts'
import { SQL } from './sql.ts'

/** A row of the jobs table as the database gives it back. */
type Row = Record<string, unknown>

const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v ?? 0))
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

/** Why a job cannot run when somebody has repaired its row by hand, and not well. */
const UNREADABLE = 'its payload in the queue is not JSON'

/** The payload of a row, `undefined` when it has none; or that it cannot be read. */
function payloadOf(row: Row): { payload: unknown; unreadable?: true } {
  const text = str(row.payload)
  try {
    return { payload: text === undefined ? undefined : JSON.parse(text) }
  } catch {
    return { payload: undefined, unreadable: true }
  }
}

/** A row as a job record. A payload that cannot be read is left out. */
function record(row: Row, payload = payloadOf(row).payload): JobRecord {
  const job: JobRecord = {
    id: String(row.id),
    name: String(row.name),
    payload,
    attempts: num(row.attempts),
    runAt: num(row.run_at),
    createdAt: num(row.created_at),
  }
  const key = str(row.job_key)
  const requestId = str(row.request_id)
  const error = str(row.error)
  if (key !== undefined) {
    const prefix = scopedKey(job.name, '')
    job.key = key.startsWith(prefix) ? key.slice(prefix.length) : key
  }
  if (requestId !== undefined) job.requestId = requestId
  if (error !== undefined) job.error = error
  if (row.failed_at !== null && row.failed_at !== undefined) job.failedAt = num(row.failed_at)
  return job
}

/** Jobs in `db` (tables `fyrqo_jobs` and `fyrqo_job_locks`, made on first use). */
export function databaseQueue(db: Database): JobQueue {
  let ready: SharedRun<void> | undefined
  const create = async (): Promise<void> => {
    await db.run(SQL.createJobs)
    await db.run(SQL.createIndex)
    await db.run(SQL.createLocks)
  }
  /** Those who come at once share it. One that failed, or whose request the host ended, is tried again. */
  const init = (): Promise<void> =>
    shared(
      () => ready,
      () => {
        ready = new SharedRun(create, JOBS_QUEUE_TIMEOUT)
        return ready
      },
    )
  const insert = (job: JobRecord) =>
    db.run(SQL.insert, [
      job.id,
      job.name,
      job.payload === undefined ? null : JSON.stringify(job.payload),
      job.attempts,
      Math.floor(job.runAt),
      job.key === undefined ? null : scopedKey(job.name, job.key),
      job.requestId ?? null,
      Math.floor(job.createdAt),
    ])
  return {
    async push(job) {
      await init()
      // Twice at most: the job holding the key may finish between the insert and the lookup.
      for (let i = 0; i < 2; i++) {
        if ((await insert(job)).changes > 0 || job.key === undefined) return job.id
        const [held] = await db.query<{ id: unknown }>(SQL.byKey, [scopedKey(job.name, job.key)])
        if (held) return String(held.id)
      }
      throw new Error(`[fyrqo] jobs: ${job.name} was not queued (key ${job.key})`)
    },
    async claim(name, limit, now, until) {
      await init()
      const t = Math.floor(now)
      const due = [name, t, t, limit]
      // Most of the time there is none. That is a read, which waits for no writer.
      const line = (await db.query<{ id: unknown }>(SQL.due, due)).map((row) => String(row.id))
      if (line.length === 0) return []
      const out: JobRecord[] = []
      for (const row of await db.query<Row>(SQL.take, [Math.floor(until), t, ...due])) {
        const { payload, unreadable } = payloadOf(row)
        const job = record(row, payload)
        if (!unreadable) {
          out.push(job)
          continue
        }
        console.error(`[fyrqo] job ${name}: ${job.id} is a dead letter: ${UNREADABLE}`)
        // One that is not noted now is met again after its lease.
        await db.run(SQL.dead, [UNREADABLE, t, job.id, job.attempts]).catch(() => {})
      }
      // An update answers in an order of its own.
      return out.sort((a, b) => line.indexOf(a.id) - line.indexOf(b.id))
    },
    async complete(id) {
      await init()
      await db.run(SQL.complete, [id])
    },
    async fail(job, error, runAt, now) {
      await init()
      if (runAt === null) await db.run(SQL.dead, [error, Math.floor(now), job.id, job.attempts])
      else await db.run(SQL.again, [Math.floor(runAt), error, job.id, job.attempts])
    },
    async release(jobs) {
      await init()
      for (const job of jobs) await db.run(SQL.release, [job.id, job.attempts])
    },
    async failed(limit) {
      await init()
      return (await db.query<Row>(SQL.failed, [limit])).map((row) => record(row))
    },
    async retry(id, now) {
      await init()
      return (await db.run(SQL.retry, [Math.floor(now), id])).changes === 1
    },
    async unlock(key, until) {
      await init()
      await db.run(SQL.unlockTick, [key, Math.floor(until)])
    },
    async names(now) {
      await init()
      const t = Math.floor(now)
      const rows = await db.query(SQL.names, [t, t])
      return rows.map((row) => ({ name: String(row.name), jobs: num(row.jobs) }))
    },
    async counts(now) {
      await init()
      const names = new Map<string, QueueCounts>()
      for (const row of await db.query(SQL.counts, [Math.floor(now)])) {
        const name = String(row.name)
        const count = names.get(name) ?? { name, waiting: 0, dead: 0 }
        count[row.state === 'failed' ? 'dead' : 'waiting'] = num(row.jobs)
        names.set(name, count)
      }
      return [...names.values()]
    },
    async lock(key, now, until) {
      await init()
      await db.run(SQL.unlock, [Math.floor(now)])
      return (await db.run(SQL.lock, [key, Math.floor(until)])).changes === 1
    },
  }
}
