// `ctx.jobs` and one run of a job: payload checks, retries with backoff, dead letters and `handleError`'s report,
// timeouts; the runner's polling and schedules; the hosts' calls (cron path, Cloudflare batches).
import { describe, expect, test } from 'bun:test'
import { memoryKv, sqlite } from '#data'
import {
  createJobs,
  drain,
  enqueueTick,
  type Job,
  type JobContext,
  type JobEvent,
  JobPayloadError,
  type JobsRuntimeOptions,
  job,
  jobsHost,
  memoryQueue,
  type QueueMessage,
  resolveJob,
  runDue,
  startRunner,
  tick,
} from '#jobs'
import { s } from '#openapi'
import { error } from '#server'
import { memoryFiles } from '../../src/cli/testing/context.ts'

const data = () => ({
  kv: memoryKv(),
  db: sqlite(':memory:'),
  files: memoryFiles(),
  kvs: {},
  dbs: {},
})

function runtime(jobs: Record<string, Job>, extra: Partial<JobsRuntimeOptions> = {}) {
  const events: JobEvent[] = []
  const rt = createJobs({ jobs, data: data(), log: (e) => events.push(e), ...extra })
  return { rt, events }
}

const quick = { retry: { attempts: 2, minDelay: 0, backoff: 'fixed' as const } }

describe('job() and its options', () => {
  test('defaults, and warnings for options that make no sense', () => {
    const warnings: string[] = []
    const spec = resolveJob(
      'x',
      job({
        retry: { attempts: 0, backoff: 'linear', minDelay: '2s', maxDelay: '1s' },
        timeout: -1,
        schedule: '61 * * * *',
        timezone: 'Nowhere/Land',
        run() {},
      }),
      (m) => warnings.push(m),
    )
    expect(spec).toEqual({
      attempts: 3,
      backoff: 'linear',
      minDelay: 2000,
      maxDelay: 2000,
      timeout: 60_000,
      concurrency: 1,
    })
    expect(warnings).toHaveLength(4)
    expect(warnings.join('\n')).toContain('retry.attempts')
    expect(warnings.join('\n')).toContain('not scheduled')
  })
  test('a payload schema is written as JSON Schema for the Rust runtime', () => {
    const spec = resolveJob(
      'mail',
      job({ payload: s.object({ to: s.string() }), run() {} }),
      () => {},
    )
    expect(spec.payload).toMatchObject({ type: 'object', properties: { to: { type: 'string' } } })
  })
})

describe('ctx.jobs.send', () => {
  test('checks the payload, the name and the size', async () => {
    const { rt } = runtime(
      { mail: job({ payload: s.object({ to: s.string() }), run() {} }) },
      { options: { maxPayloadBytes: 50 } },
    )
    const jobs = rt.client({}, 'req-1')
    await expect(jobs.send('mail', { to: 1 })).rejects.toBeInstanceOf(JobPayloadError)
    await expect(jobs.send('nope')).rejects.toThrow('no job named "nope"')
    await expect(jobs.send('mail', { to: 'x'.repeat(100) })).rejects.toThrow('maxPayloadBytes')
    const id = await jobs.send('mail', { to: 'a@b.c' }, { delay: '1m' })
    const [queued] = await rt.queue.claim('mail', 1, Date.now() + 61_000, Date.now() + 120_000)
    expect(queued).toMatchObject({ id, payload: { to: 'a@b.c' }, requestId: 'req-1' })
  })
})

describe('a run', () => {
  test('done: the job is gone, and its context has the request id and the stores', async () => {
    let seen: JobContext | undefined
    let got: unknown
    const { rt, events } = runtime({
      mail: job({
        run(ctx, payload) {
          seen = ctx
          got = payload
        },
      }),
    })
    await rt.client({ env: { A: 1 } }, 'req-9').send('mail', { to: 'x' })
    expect(await drain(rt, { env: { A: 1 } })).toMatchObject([{ name: 'mail', outcome: 'done' }])
    expect(got).toEqual({ to: 'x' })
    expect(seen?.requestId).toBe('req-9')
    expect(seen?.job).toMatchObject({ name: 'mail', attempt: 1, attempts: 3 })
    expect(seen?.platform).toEqual({ env: { A: 1 } })
    expect(events.map((e) => e.event)).toEqual(['queued', 'done'])
    expect(await drain(rt, {})).toEqual([])
  })
  test('a failure is retried, then becomes a dead letter reported once', async () => {
    const reports: { error: unknown; ctx: JobContext }[] = []
    let runs = 0
    const { rt, events } = runtime(
      {
        flaky: job({
          ...quick,
          run() {
            runs++
            throw new Error(`no ${runs}`)
          },
        }),
      },
      { report: (error, ctx) => reports.push({ error, ctx }) },
    )
    const jobs = rt.client({})
    const id = await jobs.send('flaky')
    await drain(rt, {})
    expect(runs).toBe(2)
    expect(events.map((e) => e.event)).toEqual(['queued', 'retry', 'failed'])
    expect(reports).toHaveLength(1)
    expect(String(reports[0]?.error)).toContain('no 2')
    expect(reports[0]?.ctx.job).toMatchObject({ id, attempt: 2, attempts: 2 })
    const [dead] = await jobs.failed()
    expect(dead).toMatchObject({ id, name: 'flaky', attempts: 2, error: 'no 2' })
    expect(await jobs.retry(id)).toBe(true)
    await drain(rt, {})
    expect(runs).toBe(4)
  })
  test('an error that a run returns is a failure too; a response it returns is not', async () => {
    const { rt, events } = runtime({
      mail: job({ ...quick, run: async () => error(502, 'the mail server') }),
      ping: job({ ...quick, run: () => new Response('pong') }),
    })
    await rt.client({}).send('mail')
    await rt.client({}).send('ping')
    await drain(rt, {})
    const of = (name: string) => events.filter((e) => e.name === name).map((e) => e.event)
    expect(of('mail')).toEqual(['queued', 'retry', 'failed'])
    expect(of('ping')).toEqual(['queued', 'done'])
    expect(await rt.client({}).failed()).toMatchObject([{ name: 'mail', error: 'the mail server' }])
  })
  test('a run past its timeout fails, its signal aborted', async () => {
    let signal: AbortSignal | undefined
    const { rt } = runtime({
      slow: job({
        timeout: 20,
        run: (ctx) => {
          signal = ctx.signal
          return new Promise(() => {})
        },
      }),
    })
    await rt.client({}).send('slow')
    const [claimed] = await rt.queue.claim('slow', 1, Date.now(), Date.now() + 1000)
    if (!claimed) throw new Error('not claimed')
    const out = await rt.execute(claimed, {})
    expect(String(out?.error)).toContain('timed out after 20 ms')
    expect(signal?.aborted).toBe(true)
  })
  test("the app's own queue as the driver", async () => {
    const queue = memoryQueue()
    const { rt } = runtime({ a: job({ run() {} }) }, { options: { driver: queue } })
    expect(rt.driver).toBe('custom')
    await rt.client({}).send('a')
    expect(await queue.claim('a', 1, Date.now(), Date.now() + 1000)).toHaveLength(1)
  })
})

describe('schedules', () => {
  test('one run per tick across instances sharing a queue', async () => {
    const queue = memoryQueue()
    const daily = { daily: job({ schedule: '0 2 * * *', run() {} }) }
    const a = runtime(daily, { options: { driver: queue } }).rt
    const b = runtime(daily, { options: { driver: queue } }).rt
    const at = Date.parse('2026-03-01T02:00:20Z')
    expect(await tick(a, at)).toBe(1)
    expect(await tick(b, at)).toBe(0)
    expect(await tick(a, Date.parse('2026-03-01T02:01:00Z'))).toBe(0)
    expect(await enqueueTick(b, 'daily', Date.parse('2026-03-02T02:00:00Z'), at)).toBe(true)
    expect(
      await queue.claim('daily', 5, Date.parse('2026-03-03T00:00:00Z'), Infinity),
    ).toHaveLength(2)
  })
  test('runDue: the ticks since `since` (the latest once), then what is due, with how each run went', async () => {
    const sent: string[] = []
    const { rt } = runtime({
      daily: job({ schedule: '0 2 * * *', run() {} }),
      mail: job({ run() {} }),
    })
    rt.onSend((_platform, job) => {
      if (job) sent.push(job.name)
    })
    await rt.client({}).send('mail')
    const since = Date.now() - 3 * 86_400_000
    const runs = await runDue(rt, {}, since, Date.now())
    expect(runs.map((r) => [r.name, r.outcome, r.attempt])).toEqual([
      ['daily', 'done', 1],
      ['mail', 'done', 1],
    ])
    expect(sent).toEqual(['mail']) // the tick is no send
    expect(await runDue(rt, {}, Date.now(), Date.now())).toEqual([])
  })
  test('the runner runs what is sent, and stops gracefully', async () => {
    const ran: unknown[] = []
    const { rt } = runtime({ a: job({ run: (_ctx, p) => void ran.push(p) }) })
    const runner = startRunner(rt, { platform: {}, poll: 10 })
    await rt.client({}).send('a', 1)
    await rt.client({}).send('a', 2)
    for (let i = 0; i < 50 && ran.length < 2; i++) await Bun.sleep(5)
    expect(ran).toEqual([1, 2])
    await runner.stop(100)
  })
  test('a stop past its grace gives a running job back to the queue', async () => {
    const { rt } = runtime({ hang: job({ run: () => new Promise(() => {}) }) })
    const runner = startRunner(rt, { platform: {}, poll: 10 })
    await rt.client({}).send('hang')
    await Bun.sleep(30)
    await runner.stop(10)
    const [back] = await rt.queue.claim('hang', 1, Date.now(), Date.now() + 1000)
    expect(back?.attempts).toBe(1)
  })
})

describe('jobsHost', () => {
  const host = (driver?: 'cloudflare-queues', bindings: Record<string, unknown> = {}) =>
    jobsHost({
      jobs: {
        ok: job({ run() {} }),
        bad: job({
          retry: { attempts: 2, minDelay: '30s' },
          run() {
            throw new Error('down')
          },
        }),
        daily: job({ schedule: '@daily', run() {} }),
      },
      options: driver ? { driver } : {},
      data: data(),
      bindings: () => bindings,
      bind() {},
      waitUntil() {},
      unvisited: (platform) => platform,
      hasDb: false,
      log() {},
    })

  test('the cron path: absent without CRON_SECRET, 401 with a wrong one, a tick with the right one', async () => {
    const h = host()
    const req = (auth?: string) =>
      new Request(
        'https://x.test/_fyrqo/jobs/cron',
        auth ? { headers: { authorization: auth } } : {},
      )
    expect(h.cron(req(), {}, () => undefined)).toBeUndefined()
    expect(h.cron(new Request('https://x.test/other'), {}, () => 's')).toBeUndefined()
    expect((await h.cron(req('Bearer nope'), {}, () => 's'))?.status).toBe(401)
    expect((await h.cron(req('Bearer s'), {}, () => 's'))?.status).toBe(204)
  })

  test('list: options and the next run', () => {
    const now = Date.parse('2026-03-01T10:00:00Z')
    const daily = host()
      .list(now)
      .find((j) => j.name === 'daily')
    expect(daily?.next).toBe(Date.parse('2026-03-02T00:00:00Z'))
  })

  test('cloudflare-queues releases the deduplication key if the producer refuses a send', async () => {
    let attempts = 0
    const h = host('cloudflare-queues', {
      FYRQO_JOBS_QUEUE: {
        async send() {
          if (++attempts === 1) throw new Error('temporary')
        },
      },
    })
    const jobs = h.client({})
    await expect(jobs.send('ok', null, { key: '1' })).rejects.toThrow('temporary')
    const id = await jobs.send('ok', null, { key: '1' })
    expect(await jobs.send('ok', null, { key: '1' })).toBe(id)
    expect(attempts).toBe(2)
  })

  test('cloudflare-queues: send goes to the producer, a batch acks, retries after the backoff, dead-letters', async () => {
    const sent: { body: unknown; options: unknown }[] = []
    const producer = {
      send: async (body: unknown, options: unknown) => void sent.push({ body, options }),
    }
    const h = host('cloudflare-queues', { FYRQO_JOBS_QUEUE: producer })
    await h.client({}).send('ok')
    await h.client({}).send('bad')
    expect(sent).toHaveLength(2)
    const outcome: string[] = []
    const message = (body: unknown, attempts: number): QueueMessage => ({
      id: crypto.randomUUID(),
      body,
      attempts,
      ack: () => void outcome.push('ack'),
      retry: (o) => void outcome.push(`retry ${o?.delaySeconds}`),
    })
    await h.consume(
      {
        queue: 'app-jobs',
        messages: [message(sent[0]?.body, 1), message(sent[1]?.body, 1), message({ nope: 1 }, 1)],
      },
      {},
    )
    expect(outcome.sort()).toEqual(['ack', 'ack', 'retry 30'])
    outcome.length = 0
    await h.consume({ queue: 'app-jobs', messages: [message(sent[1]?.body, 2)] }, {})
    expect(outcome).toEqual(['ack'])
    expect(await h.client({}).failed()).toHaveLength(1)
  })
})

test('late scheduled ticks retry an interrupted enqueue exactly once', async () => {
  const queue = memoryQueue()
  const push = queue.push
  let fail = true
  const { rt } = runtime(
    { daily: job({ schedule: '0 1 * * *', run() {} }) },
    {
      queue: {
        ...queue,
        async push(record) {
          if (fail) {
            fail = false
            throw new Error('offline')
          }
          return push(record)
        },
      },
    },
  )
  const time = Date.UTC(2026, 0, 1, 1, 5)
  await expect(tick(rt, time)).rejects.toThrow('offline')
  expect(await tick(rt, time)).toBe(1)
  expect(await tick(rt, time + 60000)).toBe(0)
})

test('expired leases count toward the declared run limit', async () => {
  let calls = 0
  const { rt } = runtime({
    mail: job({
      ...quick,
      run() {
        calls++
      },
    }),
  })
  await rt.client({}).send('mail')
  const now = Date.now() + 10
  for (let i = 0; i < 2; i++)
    expect(await rt.queue.claim('mail', 1, now + i, now + i + 1)).toHaveLength(1)
  const [jobRecord] = await rt.queue.claim('mail', 1, now + 2, now + 100)
  if (!jobRecord) throw new Error('missing job')
  await rt.run(jobRecord, {})
  expect(calls).toBe(0)
  expect(await rt.queue.failed(10)).toHaveLength(1)
})
