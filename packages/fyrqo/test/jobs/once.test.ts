/** A schedule runs once per due time, whichever instance of the app gets its host's calls. */
import { describe, expect, test } from 'bun:test'
import { type Database, memoryKv, sqlite } from '#data'
import {
  createJobs,
  databaseQueue,
  drain,
  type JobsConfig,
  job,
  jobsHost,
  memoryQueue,
  tick,
} from '#jobs'
import { memoryFiles } from '../../src/cli/testing/context.ts'

const MINUTE = 60_000
const night = Date.UTC(2026, 2, 1, 2)
const jobs = {
  nightly: job({ schedule: '0 2 * * *', run() {} }),
  often: job({ schedule: '*/5 * * * *', run() {} }),
}
const data = (db: Database) => ({
  kv: memoryKv(),
  db,
  files: memoryFiles(),
  kvs: {},
  dbs: {},
})

/** A new instance of the app: a cold start, or another server. */
const instance = (options: JobsConfig = {}, db = sqlite()) =>
  createJobs({ jobs, options, data: data(db), log() {} })

describe('a host that calls once a minute', () => {
  /** How often the 02:00 job runs from 01:58 to 03:05, when each call reaches a new instance. */
  const runs = async (make: () => ReturnType<typeof instance>): Promise<number> => {
    let count = 0
    for (let at = night - 2 * MINUTE; at < night + 65 * MINUTE; at += MINUTE) {
      const rt = make()
      await tick(rt, at + 3_000)
      count += (await drain(rt, {})).filter((r) => r.name === 'nightly').length
    }
    return count
  }

  test('runs a job once, on every driver', async () => {
    expect(await runs(() => instance())).toBe(1)
    expect(await runs(() => instance({ driver: memoryQueue() }))).toBe(1)
    const db = sqlite()
    expect(await runs(() => instance({ driver: 'database' }, db))).toBe(1)
    expect(await runs(() => instance({ driver: databaseQueue(db) }))).toBe(0)
  })

  test('makes up a missed run where all instances share the locks', async () => {
    const later = night + 7 * MINUTE
    // Nobody can tell whether another instance made it.
    expect(await tick(instance(), later)).toBe(0)
    const db = sqlite()
    const shared = () => instance({ driver: 'database' }, db)
    expect(await tick(shared(), later)).toBe(2)
    expect(await tick(shared(), later + MINUTE)).toBe(0)
  })
})

describe('Cloudflare, whose isolates come and go', () => {
  const worker = (db?: Database) => {
    const sent: unknown[] = []
    const env = { FYRQO_JOBS_QUEUE: { send: async (body: object) => void sent.push(body) } }
    /** An event in a new isolate: of the jobs' own cron trigger, or of a cron of the app's. */
    const event = (minute: number, jobsCron = true) =>
      jobsHost({
        jobs: { nightly: jobs.nightly },
        options: { driver: 'cloudflare-queues' },
        data: data(db ?? sqlite()),
        hasDb: db !== undefined,
        bindings: () => env,
        bind() {},
        waitUntil() {},
        unvisited: (platform) => platform,
        log() {},
      }).scheduled(night + minute * MINUTE, { env }, jobsCron)
    return { sent, event }
  }

  test('without a database, the jobs’ own trigger queues a run in its minute', async () => {
    const { sent, event } = worker()
    // Two events of one minute can reach two isolates at once.
    await Promise.all([event(0), event(0, false)])
    for (let minute = 5; minute < 60; minute += 5) await event(minute, minute % 2 === 0)
    expect(sent).toHaveLength(1)
  })

  test('with a database, every event can make up a missed run', async () => {
    const { sent, event } = worker(sqlite())
    await event(5, false)
    await event(5)
    await event(6)
    expect(sent).toHaveLength(1)
  })
})
