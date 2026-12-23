/**
 * The `database` driver: jobs in a table of any `Database` (`ctx.db`: SQLite, D1, or the app's own driver), safe for
 * several workers and instances. A job is claimed with a conditional update, so two workers never take the same run.
 */
import { SHARED_RUN_TIMEOUT } from '#config/defaults'
import { SharedRun, shared } from '#config/shared-run'
import type { Database } from '#data'
import type { JobRecord } from '#spec'
import { type JobQueue, scopedKey } from './queue.ts'
import { SQL } from './sql.ts'

/** A row of the jobs table as the database gives it back. */
type Row = Record<string, unknown>

const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v ?? 0))
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

/** A row as a job record. */
function record(row: Row): JobRecord {
  const text = str(row.payload)
  const job: JobRecord = {
    id: String(row.id),
    name: String(row.name),
    payload: text === undefined ? undefined : JSON.parse(text),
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
        ready = new SharedRun(create, SHARED_RUN_TIMEOUT)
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
      const due = await db.query<{ id: unknown }>(SQL.due, [name, t, t, limit])
      const out: JobRecord[] = []
      for (const { id } of due) {
        // Another worker may have taken it since the select: only a row this update changed is ours.
        if ((await db.run(SQL.take, [Math.floor(until), id, t])).changes !== 1) continue
        const [row] = await db.query<Row>(SQL.read, [id])
        if (row) out.push(record(row))
      }
      return out
    },
    async complete(id) {
      await init()
      await db.run(SQL.complete, [id])
    },
    async fail(job, error, runAt, now) {
      await init()
      if (runAt === null) await db.run(SQL.dead, [error, Math.floor(now), job.id])
      else await db.run(SQL.again, [Math.floor(runAt), error, job.id])
    },
    async release(jobs) {
      await init()
      for (const job of jobs) await db.run(SQL.release, [job.id])
    },
    async failed(limit) {
      await init()
      return (await db.query<Row>(SQL.failed, [limit])).map(record)
    },
    async retry(id, now) {
      await init()
      return (await db.run(SQL.retry, [Math.floor(now), id])).changes === 1
    },
    async unlock(key, until) {
      await init()
      await db.run(SQL.unlockTick, [key, Math.floor(until)])
    },
    async lock(key, now, until) {
      await init()
      await db.run(SQL.unlock, [Math.floor(now)])
      return (await db.run(SQL.lock, [key, Math.floor(until)])).changes === 1
    },
  }
}
