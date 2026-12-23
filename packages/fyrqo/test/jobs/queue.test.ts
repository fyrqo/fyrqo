// The queue contract, the same for the memory driver and the database driver (here on SQLite): what the runner and
// `ctx.jobs` rely on whatever holds the jobs.
import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Database, memoryKv, sqlite } from '#data'
import {
  createJobs,
  databaseQueue,
  drain,
  type JobQueue,
  type JobRecord,
  job,
  memoryQueue,
  startRunner,
} from '#jobs'
import { memoryFiles } from '../../src/cli/testing/context.ts'

const dir = mkdtempSync(join(tmpdir(), 'fyrqo-jobs-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
let n = 0

const record = (name: string, extra: Partial<JobRecord> = {}): JobRecord => ({
  id: crypto.randomUUID(),
  name,
  attempts: 0,
  runAt: 1000,
  createdAt: 1000,
  ...extra,
})

const drivers: [string, () => JobQueue][] = [
  ['memory', () => memoryQueue()],
  ['database', () => databaseQueue(sqlite(join(dir, `q${++n}.db`)))],
]

for (const [driver, make] of drivers)
  describe(`${driver} driver`, () => {
    test('a deduplication key is scoped to its job name', async () => {
      const q = make()
      const a = record('mail', { key: 'shared' })
      const b = record('digest', { key: 'shared' })
      expect(await q.push(a)).toBe(a.id)
      expect(await q.push(b)).toBe(b.id)
      expect(await q.push(record('digest', { key: 'shared' }))).toBe(b.id)
      expect(await q.claim('digest', 1, 2000, 9000)).toMatchObject([{ key: 'shared' }])
    })
    test('push, claim (counting the attempt), complete', async () => {
      const q = make()
      const job = record('mail', { payload: { to: 'a@b.c' }, requestId: 'r1' })
      expect(await q.push(job)).toBe(job.id)
      expect(await q.claim('other', 5, 2000, 9000)).toEqual([])
      const [got, ...rest] = await q.claim('mail', 5, 2000, 9000)
      expect(rest).toEqual([])
      expect(got).toEqual({ ...job, attempts: 1 })
      // Held: nobody else gets it before its lease ends.
      expect(await q.claim('mail', 5, 3000, 9000)).toEqual([])
      await q.complete(job.id)
      expect(await q.claim('mail', 5, 20_000, 30_000)).toEqual([])
    })
    test('a job without a payload, and one not due yet', async () => {
      const q = make()
      const job = record('tick', { runAt: 5000 })
      await q.push(job)
      expect(await q.claim('tick', 1, 4999, 9000)).toEqual([])
      const [got] = await q.claim('tick', 1, 5000, 9000)
      expect(got?.payload).toBeUndefined()
    })
    test('a lease that ran out is claimed again, its attempt counted', async () => {
      const q = make()
      const job = record('slow')
      await q.push(job)
      await q.claim('slow', 1, 1000, 2000)
      const [again] = await q.claim('slow', 1, 2001, 3000)
      expect(again?.attempts).toBe(2)
    })
    test('claim takes at most `limit`, oldest due first', async () => {
      const q = make()
      for (const runAt of [3000, 1000, 2000]) await q.push(record('batch', { runAt }))
      const got = await q.claim('batch', 2, 5000, 9000)
      expect(got.map((j) => j.runAt)).toEqual([1000, 2000])
    })
    test('fail: again later, then a dead letter; retry brings it back', async () => {
      const q = make()
      const job = record('flaky', { key: 'k1' })
      await q.push(job)
      const [first] = await q.claim('flaky', 1, 1000, 9000)
      if (!first) throw new Error('not claimed')
      await q.fail(first, 'boom', 5000, 1000)
      expect(await q.claim('flaky', 1, 4999, 9000)).toEqual([])
      const [second] = await q.claim('flaky', 1, 5000, 9000)
      if (!second) throw new Error('not claimed again')
      expect(second.attempts).toBe(2)
      await q.fail(second, 'boom again', null, 6000)
      const [dead] = await q.failed(10)
      expect(dead).toMatchObject({ id: job.id, error: 'boom again', failedAt: 6000, attempts: 2 })
      // A dead letter holds its key no more: the same key queues a new job.
      const fresh = record('flaky', { key: 'k1' })
      expect(await q.push(fresh)).toBe(fresh.id)
      expect(await q.retry(job.id, 7000)).toBe(true)
      expect(await q.retry(job.id, 7000)).toBe(false)
      expect(await q.failed(10)).toEqual([])
      const back = await q.claim('flaky', 5, 7000, 9000)
      expect(back.map((j) => j.id).sort()).toEqual([job.id, fresh.id].sort())
      expect(back.find((j) => j.id === job.id)?.attempts).toBe(1)
    })
    test('a key holds one waiting or running job', async () => {
      const q = make()
      const a = record('sync', { key: 'user:1' })
      const b = record('sync', { key: 'user:1' })
      expect(await q.push(a)).toBe(a.id)
      expect(await q.push(b)).toBe(a.id)
      await q.claim('sync', 1, 1000, 9000)
      expect(await q.push(b)).toBe(a.id)
      await q.complete(a.id)
      expect(await q.push(b)).toBe(b.id)
    })
    test('release gives a claimed job back unrun, its attempt not counted', async () => {
      const q = make()
      const job = record('stop')
      await q.push(job)
      const claimed = await q.claim('stop', 1, 1000, 9000)
      await q.release(claimed)
      const [again] = await q.claim('stop', 1, 1001, 9000)
      expect(again?.attempts).toBe(1)
    })
    test('lock: the first caller only, until it runs out', async () => {
      const q = make()
      expect(await q.lock('daily@1', 1000, 5000)).toBe(true)
      expect(await q.lock('daily@1', 2000, 6000)).toBe(false)
      expect(await q.lock('daily@2', 2000, 6000)).toBe(true)
      expect(await q.lock('daily@1', 5001, 9000)).toBe(true)
    })
    test('dead letters, newest first, limited', async () => {
      const q = make()
      for (const at of [1, 2, 3]) {
        const job = record('x')
        await q.push(job)
        const [c] = await q.claim('x', 1, 1000, 9000)
        if (c) await q.fail(c, `e${at}`, null, 1000 + at)
      }
      expect((await q.failed(2)).map((j) => j.error)).toEqual(['e3', 'e2'])
    })
  })

describe('memory driver bounds', () => {
  test('push throws past maxQueued; dead letters past maxFailed are dropped', async () => {
    const q = memoryQueue({ maxQueued: 2, maxFailed: 1 })
    await q.push(record('a'))
    await q.push(record('a'))
    await expect(q.push(record('a'))).rejects.toThrow('maxQueued')
    for (const c of await q.claim('a', 2, 1000, 9000)) await q.fail(c, 'x', null, 1000)
    expect(await q.failed(10)).toHaveLength(1)
  })
})

describe('a database that is away for a moment', () => {
  /** `db`, whose statement number `at` (from 0) fails. */
  const failingOnce = (db: Database, at: number): Database => {
    let count = 0
    const statement = <T>(run: () => Promise<T>): Promise<T> =>
      count++ === at ? Promise.reject(new Error('connection reset')) : run()
    return {
      query: (...input) => statement(() => db.query(...input)),
      run: (...input) => statement(() => db.run(...input)),
    }
  }
  const work = (run: (payload: unknown) => void) =>
    createJobs({
      jobs: {
        work: job({
          retry: { attempts: 1 },
          concurrency: 3,
          run: (_ctx, payload) => run(payload),
        }),
      },
      data: {
        kv: memoryKv(),
        db: sqlite(':memory:'),
        files: memoryFiles(),
        kvs: {},
        dbs: {},
      },
      options: { driver: queue },
      log() {},
    })
  let queue = memoryQueue()

  test('whichever statement fails: each job starts, one time, and ends well', async () => {
    const said = spyOn(console, 'error').mockImplementation(() => {})
    try {
      for (let at = 0; at < 9; at++) {
        const db = sqlite(':memory:')
        const sender = databaseQueue(db)
        for (let i = 0; i < 3; i++) await sender.push(record('work', { payload: i }))
        const ran: unknown[] = []
        queue = databaseQueue(failingOnce(db, at))
        const runner = startRunner(
          work((payload) => ran.push(payload)),
          { platform: {}, poll: 5 },
        )
        const left = async () => (await db.query('SELECT id, state FROM fyrqo_jobs')).length
        for (let i = 0; i < 200 && (await left()) > 0; i++) await Bun.sleep(5)
        await runner.stop(100)
        expect([at, ran.sort(), await left()]).toEqual([at, [0, 1, 2], 0])
      }
    } finally {
      said.mockRestore()
    }
  })

  test('a payload that is no JSON: a dead letter that says so, and its neighbours run', async () => {
    const db = sqlite(':memory:')
    queue = databaseQueue(db)
    for (const payload of ['whole', 'cut']) await queue.push(record('work', { payload }))
    await db.run(`UPDATE fyrqo_jobs SET payload = '"cu' WHERE payload = '"cut"'`)
    const ran: unknown[] = []
    const said = spyOn(console, 'error').mockImplementation(() => {})
    try {
      await drain(
        work((payload) => ran.push(payload)),
        {},
      )
      expect(ran).toEqual(['whole'])
      const [dead, ...more] = await queue.failed(10)
      expect(more).toEqual([])
      expect(dead).toMatchObject({ name: 'work', error: 'its payload in the queue is not JSON' })
      expect(dead?.payload).toBeUndefined()
      expect(said.mock.calls.join('\n')).toContain('its payload in the queue is not JSON')
    } finally {
      said.mockRestore()
    }
  })
})
