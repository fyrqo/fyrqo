// The queue contract, the same for the memory driver and the database driver (here on SQLite): what the runner and
// `ctx.jobs` rely on whatever holds the jobs.
import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JOBS_QUEUE_TIMEOUT } from '#config/defaults-jobs'
import { type Database, memoryKv, sqlite } from '#data'
import {
  createJobs,
  databaseQueue,
  drain,
  enqueueTick,
  type JobQueue,
  type JobRecord,
  job,
  jobsHost,
  memoryQueue,
  schedules,
  startRunner,
} from '#jobs'
import { memoryFiles } from '../../src/cli/testing/context.ts'
import { deferredQueue, limited, renamed } from '../../src/jobs/queue.ts'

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
  // An app whose jobs have other names there does not notice.
  ['renamed', () => renamed(memoryQueue(), { mail: 'web/mail', daily: 'web/daily', x: 'web/x' })],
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
    test('what is noted of a run changes nothing once a later one holds the job', async () => {
      const q = make()
      await q.push(record('slow'))
      const [first] = await q.claim('slow', 1, 1000, 2000)
      const [second] = await q.claim('slow', 1, 2001, 9000)
      if (!first || !second) throw new Error('not claimed')
      // The queue was told late, or a second time, because it had not answered.
      await q.fail(first, 'boom', 2100, 2050)
      await q.fail(first, 'boom', null, 2050)
      await q.release([first])
      expect(await q.claim('slow', 1, 3000, 9000)).toEqual([])
      expect(await q.failed(5)).toEqual([])
      await q.fail(second, 'boom', 3500, 3000)
      const [third] = await q.claim('slow', 1, 4000, 9000)
      expect(third?.attempts).toBe(3)
    })
    test('lock: the first caller only, until it runs out', async () => {
      const q = make()
      expect(await q.lock('daily@1', 1000, 5000)).toBe(true)
      expect(await q.lock('daily@1', 2000, 6000)).toBe(false)
      expect(await q.lock('daily@2', 2000, 6000)).toBe(true)
      expect(await q.lock('daily@1', 5001, 9000)).toBe(true)
    })
    test('counts: what is due and has not ended, and the dead letters, by name', async () => {
      const q = make()
      const sorted = async (now: number) =>
        (await q.counts?.(now))?.sort((a, b) => (a.name < b.name ? -1 : 1))
      expect(await sorted(2000)).toEqual([])
      await q.push(record('mail'))
      await q.push(record('mail'))
      await q.push(record('mail', { runAt: 5000 }))
      await q.push(record('x'))
      expect(await sorted(2000)).toEqual([
        { name: 'mail', waiting: 2, dead: 0 },
        { name: 'x', waiting: 1, dead: 0 },
      ])
      // One that runs is still in the queue; one that has failed for good is a dead letter.
      const [taken] = await q.claim('x', 1, 2000, 9000)
      expect((await sorted(2000))?.[1]).toEqual({ name: 'x', waiting: 1, dead: 0 })
      if (taken) await q.fail(taken, 'down', null, 2000)
      expect(await sorted(6000)).toEqual([
        { name: 'mail', waiting: 3, dead: 0 },
        { name: 'x', waiting: 0, dead: 1 },
      ])
    })

    test('two apps with a job of the same name: each takes its own, and has its own ticks', async () => {
      const q = make()
      const web = renamed(q, { send: 'web/send' })
      const billing = renamed(q, { send: 'billing/send' })
      const job = record('send')
      await web.push(job)
      expect(await billing.claim('send', 5, 2000, 9000)).toEqual([])
      const [got] = await web.claim('send', 5, 2000, 9000)
      expect(got).toEqual({ ...job, attempts: 1 })
      if (got) await web.fail(got, 'down', null, 2000)
      expect((await web.failed(5)).map((j) => j.name)).toEqual(['send'])
      expect((await billing.failed(5)).map((j) => j.name)).toEqual(['web/send'])
      const locks = [web, billing, web].map((app) => app.lock('send@1', 1000, 5000))
      expect(await Promise.all(locks)).toEqual([true, true, false])
      await web.unlock?.('send@1', 5000)
      expect(await web.lock('send@1', 1000, 5000)).toBe(true)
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

describe('a queue that several apps use', () => {
  const names = { mail: 'web/mail' }

  test('what waits there from before a job got its name is not taken for the app’s own', async () => {
    const queue = memoryQueue()
    const web = renamed(queue, names)
    const [before, own] = [record('mail'), record('mail')]
    await queue.push(before)
    await web.push(own)
    expect((await web.claim('mail', 5, 2000, 9000)).map((job) => job.id)).toEqual([own.id])
    const [old] = await web.claim('/mail', 5, 2000, 9000)
    expect(old).toEqual({ ...before, name: '/mail', attempts: 1 })
    if (old) await web.fail(old, 'no such job', null, 2000)
    expect((await web.failed(5)).map((job) => job.name)).toEqual(['/mail'])
    expect((await queue.failed(5)).map((job) => job.name)).toEqual(['mail'])
  })

  test('the names in it: the app’s own and those that nobody has, not those of the other apps', async () => {
    const all = ['mail', 'web/mail', 'billing/mail', 'invoice', 'gone']
    const queue = { ...memoryQueue(), names: async () => all.map((name) => ({ name, jobs: 1 })) }
    const of = async (app: JobQueue) => (await app.names?.(0))?.map(({ name }) => name)
    const others = ['billing/mail', 'invoice']
    expect(await of(renamed(queue, names, others))).toEqual(['/mail', 'mail', 'gone'])
    expect(await of(renamed(queue, {}, all.slice(1, 3)))).toEqual(['mail', 'invoice', 'gone'])
    expect(await of(deferredQueue(() => queue))).toEqual(all)
  })

  test('counts leaves out the jobs of the other apps, and passes on that a queue can’t count', async () => {
    const queue = memoryQueue()
    for (const name of ['mail', 'web/mail', 'billing/mail']) await queue.push(record(name))
    expect(await renamed(queue, names, ['billing/mail']).counts?.(2000)).toEqual([
      { name: '/mail', waiting: 1, dead: 0 },
      { name: 'mail', waiting: 1, dead: 0 },
    ])
    const { counts: _, ...plain } = queue
    for (const wrapped of [renamed(plain, names), deferredQueue(() => plain), limited(plain)])
      expect(await wrapped.counts?.(2000)).toBeUndefined()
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

describe('a queued job whose name no build has any more', () => {
  const week = 604_800_000
  const said = () => {
    const spies = [spyOn(console, 'warn'), spyOn(console, 'log'), spyOn(console, 'error')]
    for (const spy of spies) spy.mockImplementation(() => {})
    return {
      warned: () => spies[0]?.mock.calls.flat(),
      end: () => spies.map((s) => s.mockRestore()),
    }
  }
  const app = (queue: JobQueue, reported: unknown[] = []) =>
    createJobs({
      jobs: { email: job({ run() {} }) },
      data: { kv: memoryKv(), db: sqlite(':memory:'), files: memoryFiles(), kvs: {}, dbs: {} },
      options: { driver: queue },
      report: (error, ctx) => reported.push([String(error), ctx.job.name]),
      log() {},
    })
  const message = (jobs: number, name: string) =>
    `[fyrqo] jobs: ${jobs} due under the name "${name}", which this build does not have: they wait for one that does, and become dead letters 7 days after their time`

  test('the runner says so once, and it is a dead letter a week after its time', async () => {
    const queue = databaseQueue(sqlite(':memory:'))
    const now = Date.now()
    for (const runAt of [now - week - 1000, now - week + 60_000, now - 1000, now + 60_000])
      await queue.push(record('send-mail', { runAt }))
    await queue.push(record('email', { runAt: now }))
    const reported: unknown[] = []
    const heard = said()
    try {
      const runner = startRunner(app(queue, reported), { platform: {}, poll: 5 })
      for (let i = 0; i < 100 && reported.length === 0; i++) await Bun.sleep(5)
      await Bun.sleep(30)
      await runner.stop(100)
      expect(heard.warned()).toEqual([message(3, 'send-mail')])
      expect(reported).toEqual([['Error: no job named "send-mail" in this build', 'send-mail']])
      expect((await queue.failed(10)).map((job) => job.runAt)).toEqual([now - week - 1000])
      // The others wait for a build that has it.
      expect(await queue.claim('send-mail', 9, now + 60_000, now + 60_001)).toHaveLength(3)
    } finally {
      heard.end()
    }
  })

  test("a host's cron looks for them once an hour", async () => {
    const queue = databaseQueue(sqlite(':memory:'))
    await queue.push(record('send-mail', { runAt: Date.now() - week - 1000 }))
    const host = jobsHost({
      jobs: { email: job({ run() {} }) },
      own: () => queue,
      data: { kv: memoryKv(), db: sqlite(':memory:'), files: memoryFiles(), kvs: {}, dbs: {} },
      bindings: () => ({}),
      bind() {},
      waitUntil() {},
      unvisited: (platform) => platform,
      hasDb: false,
    })
    const heard = said()
    try {
      await host.scheduled(Date.parse('2026-03-01T02:59:20Z'), {})
      expect(heard.warned()).toEqual([])
      await host.scheduled(Date.parse('2026-03-01T03:00:20Z'), {})
      expect(heard.warned()).toEqual([message(1, 'send-mail')])
      expect(await queue.failed(10)).toHaveLength(1)
    } finally {
      heard.end()
    }
  })
})

describe('a database that is away for a moment', () => {
  /**
   * What becomes of one statement: an error, or no answer (the connection is cut, and nobody says so). The first three
   * make the tables: who waits for those waits ten seconds by the clock.
   */
  const fates: [string, number, () => Promise<never>][] = [
    ['an error', 0, () => Promise.reject(new Error('connection reset'))],
    ['no answer', 3, () => new Promise(() => {})],
  ]
  /** `db`, with a fate for its statement number `at` (from 0). */
  const losing = (db: Database, at: number, fate: () => Promise<never>): Database => {
    let count = 0
    const statement = <T>(run: () => Promise<T>): Promise<T> => (count++ === at ? fate() : run())
    return {
      query: (...input) => statement(() => db.query(...input)),
      run: (...input) => statement(() => db.run(...input)),
    }
  }
  /** Timers that wait for the queue for 20 ms, not for ten seconds. */
  const impatient = () => {
    const set = globalThis.setTimeout
    // Made before the spy is there: this loads `node:timers/promises`, which would keep the spy for the tests to come.
    const hurried = Object.assign(
      (run: () => void, ms?: number, ...rest: unknown[]) =>
        set(run, ms === JOBS_QUEUE_TIMEOUT ? 20 : ms, ...rest),
      set,
    )
    return spyOn(globalThis, 'setTimeout').mockImplementation(hurried)
  }
  const work = (run: (payload: unknown) => void) =>
    createJobs({
      jobs: {
        work: job({
          retry: { attempts: 1 },
          concurrency: 3,
          run: (_ctx, payload) => run(payload),
        }),
        yearly: job({ schedule: '@yearly', run() {} }),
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

  for (const [name, first, fate] of fates)
    test(`whichever statement is lost (${name}): each job starts, one time, and ends well`, async () => {
      const quiet = [spyOn(console, 'error').mockImplementation(() => {}), impatient()]
      try {
        for (let at = first; at < 9; at++) {
          const db = sqlite(':memory:')
          const sender = databaseQueue(db)
          for (let i = 0; i < 3; i++) await sender.push(record('work', { payload: i }))
          const ran: unknown[] = []
          queue = databaseQueue(losing(db, at, fate))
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
        for (const spy of quiet) spy.mockRestore()
      }
    })

  test('what the queue gives too late goes back: a job of one attempt runs, and a tick is not lost', async () => {
    const own = memoryQueue()
    const late: (() => void)[] = []
    /** Does what is asked at once, and tells of it later. */
    const slow = async <T>(answer: T): Promise<T> => {
      await new Promise<void>((tell) => late.push(tell))
      return answer
    }
    let asked = 0
    queue = {
      ...own,
      claim: async (...input) => {
        const jobs = await own.claim(...input)
        return asked++ === 0 ? slow(jobs) : jobs
      },
      lock: async (...input) => slow(await own.lock(...input)),
    }
    await queue.push(record('work', { payload: 'once' }))
    const ran: unknown[] = []
    const rt = work((payload) => ran.push(payload))
    const quiet = [spyOn(console, 'error').mockImplementation(() => {}), impatient()]
    try {
      const runner = startRunner(rt, { platform: {}, poll: 5 })
      const [ticking] = schedules(rt)
      if (!ticking) throw new Error('no schedule')
      await expect(enqueueTick(rt, ticking, 1000, 1000)).rejects.toThrow('did not answer in 10 s')
      await Bun.sleep(30)
      expect(ran).toEqual([])
      for (const tell of late) tell()
      for (let i = 0; i < 100 && ran.length === 0; i++) await Bun.sleep(5)
      await runner.stop(100)
      expect(ran).toEqual(['once'])
      expect(await own.failed(10)).toEqual([])
      expect(await own.lock('yearly@1000', 1000, 2000)).toBe(true)
    } finally {
      for (const spy of quiet) spy.mockRestore()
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
