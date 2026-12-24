// The consumer of the `cloudflare-queues` driver: what it does with the batches that Cloudflare brings. A message comes
// at most 12 hours after it was sent, up to ten at a time, and one call may take 15 minutes.
import { describe, expect, setSystemTime, spyOn, test } from 'bun:test'
import { type Database, memoryKv, sqlite } from '#data'
import { type Job, type JobContext, job, jobsHost, type QueueMessage } from '#jobs'
import { memoryFiles } from '../../src/cli/testing/context.ts'

const HOUR = 3_600_000
const start = Date.parse('2026-03-01T10:00:00Z')

/** A Worker with `jobs`, its queue (what was sent, with its delay), and what became of each message. */
function worker(jobs: Record<string, Job>, db?: Database) {
  const kv = memoryKv()
  const sent: { body: Record<string, unknown>; delay: number; at: number }[] = []
  const outcome: string[] = []
  const queue = {
    away: false,
    async send(body: Record<string, unknown>, options?: { delaySeconds?: number }) {
      if (queue.away) throw new Error('Queues is away')
      const delay = options?.delaySeconds ?? 0
      sent.push({ body: structuredClone(body), delay, at: Date.now() })
    },
  }
  const host = jobsHost({
    jobs,
    options: { driver: 'cloudflare-queues' },
    data: { kv, db: db ?? sqlite(':memory:'), files: memoryFiles(), kvs: {}, dbs: {} },
    bindings: () => ({ FYRQO_JOBS_QUEUE: queue }),
    bind() {},
    waitUntil() {},
    unvisited: (platform) => platform,
    hasDb: db !== undefined,
    log() {},
  })
  const message = (body: unknown, attempts = 1): QueueMessage => ({
    id: crypto.randomUUID(),
    timestamp: new Date(sent.find((one) => one.body === body)?.at ?? Date.now()),
    body,
    attempts,
    ack: () => void outcome.push('ack'),
    retry: (o) => void outcome.push(`retry ${o?.delaySeconds}`),
  })
  return {
    kv,
    queue,
    sent,
    outcome,
    client: host.client({}),
    /** Cloudflare brings what was sent last (or `bodies`), its delay being over. */
    bring: (bodies: unknown[] = [sent.at(-1)?.body], attempts = 1) =>
      host.consume(
        { queue: 'app-jobs', messages: bodies.map((body) => message(body, attempts)) },
        {},
      ),
  }
}

describe('cloudflare-queues', () => {
  test('a delay longer than Cloudflare holds a message: the job runs when it is over, not before', async () => {
    setSystemTime(start)
    try {
      const ran: number[] = []
      const { client, bring, sent, outcome, kv } = worker({
        trial: job({ run: () => void ran.push(Date.now() - start) }),
      })
      const id = await client.send('trial', { user: 1 }, { delay: '30h', key: 'user-1' })
      for (const at of [12, 24]) {
        setSystemTime(start + at * HOUR)
        await bring()
        // Sent again under its key, and that is no run.
        expect(ran).toEqual([])
        expect(await client.send('trial', { user: 1 }, { key: 'user-1' })).toBe(id)
      }
      setSystemTime(start + 30 * HOUR)
      await bring()
      expect(ran).toEqual([30 * HOUR])
      expect(sent.map((s) => s.delay)).toEqual([12, 12, 6].map((hours) => hours * 3600))
      expect(sent.at(-1)?.body).toMatchObject({ id, attempts: 0, payload: { user: 1 } })
      expect(outcome).toEqual(['ack', 'ack', 'ack'])
      expect(await kv.get('fyrqo:job-key:"trial":user-1')).toBeNull()
    } finally {
      setSystemTime()
    }
  })

  test('a job that comes before its time while Queues is away waits on, and has had no run by that', async () => {
    const said = spyOn(console, 'error').mockImplementation(() => {})
    try {
      // It is back at the second visit, when the job is sent again, or only once the job is due.
      for (const back of [24, 30]) {
        setSystemTime(start)
        const attempts: number[] = []
        const { client, bring, sent, outcome, queue } = worker({
          trial: job({
            retry: { attempts: 2, minDelay: 0 },
            run(ctx) {
              attempts.push(ctx.job.attempt)
              throw new Error('down')
            },
          }),
        })
        await client.send('trial', undefined, { delay: '30h' })
        let deliveries = 0
        for (const at of [12, 24, 30, 30]) {
          setSystemTime(start + at * HOUR)
          queue.away = at < back
          // A message that was sent again is a new one.
          deliveries = at === 30 && sent.length === 2 && deliveries === 2 ? 1 : deliveries + 1
          await bring(undefined, deliveries)
        }
        const held = back === 24 ? ['retry 43200', 'ack'] : ['retry 43200', 'retry 21600']
        expect([back, ...outcome]).toEqual([back, ...held, 'retry 0', 'ack'])
        expect([back, ...attempts]).toEqual([back, 1, 2])
        expect(await client.failed()).toMatchObject([{ name: 'trial', attempts: 2 }])
      }
    } finally {
      said.mockRestore()
      setSystemTime()
    }
  })

  test('a retry after more than 12 hours waits that long, and its attempts still end', async () => {
    setSystemTime(start)
    try {
      const attempts: number[] = []
      const { client, bring, sent, outcome } = worker({
        report: job({
          retry: { attempts: 2, backoff: 'fixed', minDelay: '20h' },
          run(ctx) {
            attempts.push(ctx.job.attempt)
            throw new Error('down')
          },
        }),
      })
      await client.send('report')
      await bring()
      for (const at of [12, 20]) {
        setSystemTime(start + at * HOUR)
        await bring()
      }
      expect(attempts).toEqual([1, 2])
      expect(sent.map((s) => s.delay)).toEqual([0, 12 * 3600, 8 * 3600])
      expect(outcome).toEqual(['ack', 'ack', 'ack'])
      expect(await client.failed()).toMatchObject([{ name: 'report', attempts: 2 }])
    } finally {
      setSystemTime()
    }
  })

  /** Jobs that note how many of each run at once. */
  const counting = (concurrency: number, ms = 5) => {
    const seen = { most: 0, runs: 0 }
    let now = 0
    const run = async (_ctx: JobContext): Promise<void> => {
      seen.most = Math.max(seen.most, ++now)
      await Bun.sleep(ms)
      now--
      seen.runs++
    }
    return { seen, job: job({ concurrency, run }) }
  }

  test('a batch runs at most `concurrency` of a job at once, and other jobs beside it', async () => {
    const one = counting(1)
    const two = counting(2)
    const { client, bring, sent, outcome } = worker({ one: one.job, two: two.job })
    for (let i = 0; i < 5; i++) {
      await client.send('one')
      await client.send('two')
    }
    await bring(sent.map((s) => s.body))
    expect(one.seen).toEqual({ most: 1, runs: 5 })
    expect(two.seen).toEqual({ most: 2, runs: 5 })
    expect(outcome).toEqual(Array.from({ length: 10 }, () => 'ack'))
  })

  test('what a call has no time for goes back to the queue, not counted as an attempt', async () => {
    setSystemTime(start)
    try {
      const slow = job({
        timeout: '10m',
        run: () => void setSystemTime(Date.now() + 9 * 60_000),
      })
      const { client, bring, sent, outcome } = worker({ slow })
      for (let i = 0; i < 3; i++) await client.send('slow')
      await bring(sent.map((s) => s.body))
      expect(sent.slice(3).map((s) => [s.body.id, s.body.attempts, s.delay])).toEqual(
        sent.slice(1, 3).map((s) => [s.body.id, 0, 0]),
      )
      expect(outcome).toEqual(['ack', 'ack', 'ack'])
    } finally {
      setSystemTime()
    }
  })

  test('a dead letter that the database does not take comes again, and the other runs end', async () => {
    let away = true
    const real = sqlite(':memory:')
    const refuse = async (): Promise<never> => {
      // It is away for longer than the job is held.
      setSystemTime(Date.now() + 100_000)
      throw new Error('D1 is away')
    }
    const db: Database = {
      ...real,
      run: (...input) => (away ? refuse() : real.run(...input)),
      query: (...input) => (away ? refuse() : real.query(...input)),
    }
    let ended = false
    const { client, bring, sent, outcome } = worker(
      {
        bill: job({
          retry: { attempts: 1 },
          run() {
            throw new Error('down')
          },
        }),
        other: job({
          async run() {
            await Bun.sleep(5)
            ended = true
          },
        }),
      },
      db,
    )
    await client.send('bill')
    await client.send('other')
    const said = spyOn(console, 'error').mockImplementation(() => {})
    try {
      await bring(sent.map((s) => s.body))
      expect(said.mock.calls.map((line) => line.join(' '))).toEqual([
        '[fyrqo] job bill: the queue failed: Error: D1 is away',
      ])
    } finally {
      said.mockRestore()
      setSystemTime()
    }
    expect(ended).toBe(true)
    expect(outcome.sort()).toEqual(['ack', 'retry 0'])
    away = false
    await bring([sent[0]?.body], 2)
    expect(await client.failed()).toMatchObject([{ name: 'bill' }])
  })
})
