// The queue contract, the same for the memory driver and the database driver (here on SQLite): what the runner and
// `ctx.jobs` rely on whatever holds the jobs.
import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sqlite } from '#data'
import { databaseQueue, type JobQueue, type JobRecord, memoryQueue } from '#jobs'
import { deferredQueue, renamed } from '../../src/jobs/queue.ts'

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
    test('lock: the first caller only, until it runs out', async () => {
      const q = make()
      expect(await q.lock('daily@1', 1000, 5000)).toBe(true)
      expect(await q.lock('daily@1', 2000, 6000)).toBe(false)
      expect(await q.lock('daily@2', 2000, 6000)).toBe(true)
      expect(await q.lock('daily@1', 5001, 9000)).toBe(true)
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
