// `ctx.jobs` and one run of a job: payload checks, retries with backoff, dead letters and `handleError`'s report,
// timeouts; the runner's polling and schedules; the hosts' calls (cron path, Cloudflare batches).
import { describe, expect, setSystemTime, spyOn, test } from 'bun:test'
import { memoryKv, sqlite } from '#data'
import {
  createJobs,
  databaseQueue,
  drain,
  enqueueTick,
  type Job,
  type JobContext,
  type JobEvent,
  JobPayloadError,
  type JobQueue,
  type JobsRuntimeOptions,
  job,
  jobsHost,
  memoryQueue,
  type QueueMessage,
  resolveJob,
  runDue,
  schedules,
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
    expect<unknown>(seen?.platform).toEqual({ env: { A: 1 } })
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
    const jobs = { daily: job({ schedule: '0 2 * * *', overlap: true, run() {} }) }
    const a = runtime(jobs, { options: { driver: queue } }).rt
    const b = runtime(jobs, { options: { driver: queue } }).rt
    const at = Date.parse('2026-03-01T02:00:20Z')
    expect(await tick(a, at)).toBe(1)
    expect(await tick(b, at)).toBe(0)
    expect(await tick(a, Date.parse('2026-03-01T02:01:00Z'))).toBe(0)
    const [daily] = schedules(b)
    if (!daily) throw new Error('no schedule')
    expect(await enqueueTick(b, daily, Date.parse('2026-03-02T02:00:00Z'), at)).toBe(true)
    expect(
      await queue.claim('daily', 5, Date.parse('2026-03-03T00:00:00Z'), Infinity),
    ).toHaveLength(2)
  })
  test('a run that was due while no server was there is made up for, once', async () => {
    const queue = databaseQueue(sqlite(':memory:'))
    const now = spyOn(Date, 'now')
    const said = spyOn(console, 'warn').mockImplementation(() => {})
    let ran = 0
    /** How many runs two servers make that start at `time`, or are there from one to another. */
    const started = async (
      time: string,
      driver = queue,
      schedule = '0 2 * * *',
      catchUp = true,
    ) => {
      const [from = '', to] = time.split('/')
      now.mockReturnValue(Date.parse(from))
      ran = 0
      const nightly = job({ schedule, run: () => void ran++ })
      const runners = [1, 2].map(() =>
        startRunner(runtime({ nightly }, { options: { driver } }).rt, {
          platform: {},
          poll: 5,
          catchUp,
        }),
      )
      await Bun.sleep(30)
      if (to) {
        now.mockReturnValue(Date.parse(to))
        await Bun.sleep(30)
      }
      for (const runner of runners) await runner.stop(100)
      return ran
    }
    try {
      // The app is new: nobody has missed last night's run.
      expect(await started('2026-03-01T01:00:00Z')).toBe(0)
      expect(await started('2026-03-01T02:00:05Z')).toBe(1)
      expect(said.mock.calls).toEqual([
        ['[fyrqo] job nightly: no server ran it at 2026-03-01T02:00:00.000Z, so it runs now'],
      ])
      expect(await started('2026-03-01T02:00:30Z')).toBe(0)
      // An outage of three days: the latest run, and only that.
      expect(await started('2026-03-04T09:00:00Z')).toBe(1)
      expect(await started('2026-03-04T23:00:00Z')).toBe(0)
      // Another schedule is a new one, and a development server makes nothing up.
      expect(await started('2026-03-06T09:00:00Z', queue, '0 8 * * 1')).toBe(0)
      expect(await started('2026-03-12T09:00:00Z', queue, '0 8 * * 1', false)).toBe(0)
      // The run of a week ago is still known, and the one of this week was missed.
      expect(await started('2026-03-12T10:00:00Z', queue, '0 8 * * 1')).toBe(1)
      expect(await started('2026-03-15T10:00:00Z', queue, '0 8 * * 1')).toBe(0)
      // Nobody remembers what this process's memory does not have.
      const memory = memoryQueue()
      expect(await started('2026-03-01T01:00:00Z', memory)).toBe(0)
      expect(await started('2026-03-01T02:00:05Z', memory)).toBe(0)
      // The last run was made by a version that noted no more than this. These servers make the next one.
      const old = databaseQueue(sqlite(':memory:'))
      const [at, until] = [Date.parse('2026-03-01T02:00:00Z'), Date.parse('2026-03-03T02:00:00Z')]
      await old.lock(`nightly@${at}`, at, until)
      expect(await started('2026-03-01T13:00:00Z/2026-03-02T02:00:01Z', old)).toBe(1)
      expect(await started('2026-03-03T09:00:00Z', old)).toBe(1)
    } finally {
      now.mockRestore()
      said.mockRestore()
    }
  })
  test('a clock that is set back: the next run comes by its new time, and none of them twice', async () => {
    const now = spyOn(Date, 'now')
    const said = spyOn(console, 'warn').mockImplementation(() => {})
    const at = (time: string) => Date.parse(`2026-03-01T${time}Z`)
    try {
      for (const queue of [memoryQueue(), databaseQueue(sqlite(':memory:'))]) {
        let looks = 0
        const driver: JobQueue = {
          ...queue,
          claim: (...asked) => {
            looks++
            return queue.claim(...asked)
          },
        }
        const ran: number[] = []
        const each = job({ schedule: '* * * * *', run: () => void ran.push(Date.now()) })
        const { rt } = runtime({ each }, { options: { driver } })
        // A machine that started with its clock ten hours ahead.
        now.mockReturnValue(at('22:00:30'))
        const runner = startRunner(rt, { platform: {}, poll: 5, catchUp: false })
        const right = ['12:00:30', '12:01:00', '12:00:59', '12:01:00', '12:02:00']
        for (const time of ['22:00:30', '22:01:00', ...right]) {
          now.mockReturnValue(at(time))
          // Until the runner has seen it, and done what was due.
          const seen = looks + 3
          while (looks < seen) await Bun.sleep(1)
        }
        await runner.stop(100)
        expect(ran).toEqual([at('22:01:00'), at('12:01:00'), at('12:02:00')])
      }
      // None of them was missed.
      expect(said).not.toHaveBeenCalled()
    } finally {
      now.mockRestore()
      said.mockRestore()
    }
  })
  test('a job slower than its schedule: one run waits or goes on at a time, unless the job wants them all', async () => {
    const at = (minute: number) => Date.parse('2026-03-01T02:00:01Z') + minute * 60_000
    for (const overlap of [undefined, false, true]) {
      const queue = memoryQueue()
      const sync = job({
        schedule: '* * * * *',
        ...(overlap === undefined ? {} : { overlap }),
        run() {},
      })
      const { rt, events } = runtime({ sync }, { options: { driver: queue } })
      const more = overlap ? 1 : 0
      // It waits, runs, and waits for its second attempt.
      expect(await tick(rt, at(0))).toBe(1)
      expect(await tick(rt, at(1))).toBe(more)
      const [run] = await queue.claim('sync', 1, at(1), at(9))
      if (!run) throw new Error('nothing was queued')
      expect(await tick(rt, at(2))).toBe(more)
      await queue.fail(run, 'down', at(5), at(2))
      expect(await tick(rt, at(3))).toBe(more)
      await queue.complete(run.id)
      expect(await tick(rt, at(4))).toBe(1)
      expect(events.filter((e) => e.event === 'skipped')).toEqual(
        overlap ? [] : Array(3).fill({ event: 'skipped', name: 'sync', id: run.id, attempt: 0 }),
      )
    }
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
  test('what a stop has given back is told so, and its end here is not noted: another instance has it', async () => {
    const queue = memoryQueue()
    const asked: string[] = []
    const own: JobQueue = {
      ...queue,
      release: async (jobs) => {
        asked.push(`release, aborted: ${signals.map((signal) => signal.aborted)}`)
        return queue.release(jobs)
      },
      complete: async (id) => {
        asked.push('complete')
        return queue.complete(id)
      },
      fail: async (...input) => {
        asked.push('fail')
        return queue.fail(...input)
      },
    }
    const signals: AbortSignal[] = []
    const reported: unknown[] = []
    const call = (ctx: JobContext): Promise<void> => {
      signals.push(ctx.signal)
      return new Promise((_, no) => {
        ctx.signal.addEventListener('abort', () => no(ctx.signal.reason))
      })
    }
    const { rt, events } = runtime(
      { call: job({ retry: { attempts: 1 }, run: call }) },
      { options: { driver: own }, report: (e) => reported.push(e) },
    )
    const runner = startRunner(rt, { platform: {}, poll: 5 })
    await rt.client({}).send('call')
    for (let i = 0; i < 100 && signals.length < 1; i++) await Bun.sleep(5)
    await runner.stop(10)
    const [other] = await queue.claim('call', 1, Date.now(), Date.now() + 1000)
    await Bun.sleep(20)
    expect(asked).toEqual(['release, aborted: true'])
    expect(signals[0]?.reason).toEqual(new Error('the server stops'))
    // The other instance runs it: its first attempt still.
    expect(other?.attempts).toBe(1)
    expect(await queue.failed(5)).toEqual([])
    expect([events.map((e) => e.event), reported]).toEqual([['queued'], []])
  })
})

describe("a queue of the app's own that fails", () => {
  /** What was said as an error while `run` went on. */
  const heard = async (run: (said: () => string[]) => Promise<void>): Promise<string[]> => {
    const spy = spyOn(console, 'error').mockImplementation(() => {})
    const said = (): string[] => spy.mock.calls.map((line) => line.join(' '))
    try {
      await run(said)
      return said()
    } finally {
      spy.mockRestore()
    }
  }
  /** One topic for each job, as a broker has them: `mail` has none yet. */
  const broker = (failure = new Error('no topic "mail"')) => {
    const queue = memoryQueue()
    let asked = 0
    const own: JobQueue = {
      ...queue,
      claim: async (name, ...rest) => {
        if (name !== 'mail') return queue.claim(name, ...rest)
        asked++
        throw failure
      },
    }
    return { own, asked: () => asked }
  }
  const ran: string[] = []
  const jobs = {
    first: job({ run: () => void ran.push('first') }),
    mail: job({ run: () => void ran.push('mail') }),
    report: job({ run: () => void ran.push('report') }),
  }
  const started = async (queue: JobQueue, more: Record<string, Job> = {}) => {
    ran.length = 0
    const { rt } = runtime({ ...jobs, ...more }, { options: { driver: queue } })
    for (const name of ['first', 'mail', 'report']) await rt.client({}).send(name)
    return rt
  }

  test('for one job: the others run, and it is told once', async () => {
    const { own, asked } = broker()
    const said = await heard(async () => {
      const runner = startRunner(await started(own), { platform: {}, poll: 5 })
      for (let i = 0; i < 100 && (ran.length < 2 || asked() < 3); i++) await Bun.sleep(5)
      await runner.stop(100)
    })
    expect(ran).toEqual(['first', 'report'])
    expect(said).toEqual(['[fyrqo] jobs: the queue failed: Error: no topic "mail"'])
  })
  test('to answer, for one job: the others run at once, and are looked for at each poll', async () => {
    const queue = memoryQueue()
    const open = Promise.withResolvers<never[]>()
    const looks: string[] = []
    const own: JobQueue = {
      ...queue,
      claim: async (name, ...rest) => {
        looks.push(name)
        return name === 'mail' ? open.promise : queue.claim(name, ...rest)
      },
    }
    const runner = startRunner(await started(own), { platform: {}, poll: 5 })
    for (let i = 0; i < 100 && looks.length < 10; i++) await Bun.sleep(5)
    // It waits for the open question as long as it is told to.
    await runner.stop(20)
    expect(ran).toEqual(['first', 'report'])
    expect(looks.filter((name) => name === 'mail')).toHaveLength(1)
    // After ten seconds without an answer the log says so, in the middle of another test.
    open.resolve([])
  })
  test('behind a request too, and whoever waits hears of it', async () => {
    const rt = await started(broker().own)
    await expect(drain(rt, {})).rejects.toThrow('no topic "mail"')
    expect(ran).toEqual(['first', 'report'])
  })
  test('for a schedule: the jobs run, and the schedule is tried at each poll, not without a pause', async () => {
    // A refused connection has no message on Node.
    const failure = new AggregateError([new Error('connect ECONNREFUSED')])
    let locks = 0
    const own: JobQueue = {
      ...memoryQueue(),
      lock: async () => {
        locks++
        throw failure
      },
    }
    const at = Date.parse('2026-03-01T01:59:59.990Z')
    const now = spyOn(Date, 'now').mockReturnValue(at)
    const said = await heard(async () => {
      const rt = await started(own, { daily: job({ schedule: '0 2 * * *', run() {} }) })
      const runner = startRunner(rt, { platform: {}, poll: 20 })
      now.mockReturnValue(at + 60_000)
      await Bun.sleep(150)
      await runner.stop(100)
    }).finally(() => now.mockRestore())
    expect(ran).toEqual(['first', 'mail', 'report'])
    expect(said).toEqual(['[fyrqo] jobs: the queue failed: AggregateError'])
    expect(locks).toBeGreaterThan(1)
    expect(locks).toBeLessThan(20)
  })
  test('for a tick, after its lock or before the job is stored: it is queued all the same, once', async () => {
    const at = Date.parse('2026-03-01T01:59:59.990Z')
    for (const lost of ['the answer to the lock', 'the job, and the lock stays']) {
      const queue = memoryQueue()
      let failures = 0
      const fails = (): never => {
        failures++
        throw new Error('connection reset')
      }
      const own: JobQueue = {
        ...queue,
        lock: async (...input) => {
          const got = await queue.lock(...input)
          return lost === 'the answer to the lock' && failures === 0 ? fails() : got
        },
        push: async (job) => {
          return lost !== 'the answer to the lock' && failures === 0 ? fails() : queue.push(job)
        },
        unlock: async (...input) =>
          failures === 1 && lost.endsWith('stays') ? fails() : queue.unlock?.(...input),
      }
      let runs = 0
      const daily = job({ schedule: '0 2 * * *', run: () => void runs++ })
      const now = spyOn(Date, 'now').mockReturnValue(at)
      try {
        await heard(async () => {
          const { rt } = runtime({ daily }, { options: { driver: own } })
          const runner = startRunner(rt, { platform: {}, poll: 5 })
          now.mockReturnValue(at + 60_000)
          await Bun.sleep(60)
          await runner.stop(100)
        })
      } finally {
        now.mockRestore()
      }
      expect([lost, runs]).toEqual([lost, 1])
    }
  })
  test("for one of the schedules at a host's cron: the others run, and the host hears of all that failed", async () => {
    ran.length = 0
    const own: JobQueue = {
      ...broker().own,
      lock: async (key) => {
        if (key.startsWith('mail@')) throw new Error('no locks')
        return true
      },
    }
    const schedule = '0 2 * * *'
    const h = jobsHost({
      jobs: {
        first: jobs.first,
        mail: job({ schedule, run() {} }),
        nightly: job({ schedule, run: () => void ran.push('nightly') }),
      },
      options: {},
      own: () => own,
      data: data(),
      bindings: () => ({}),
      bind() {},
      waitUntil() {},
      unvisited: (platform) => platform,
      hasDb: false,
      log() {},
    })
    h.queueOnly()
    await h.client({}).send('first')
    await expect(h.scheduled(Date.parse('2026-03-01T02:00:20Z'), {})).rejects.toThrow(
      'Error: no locks\nError: no topic "mail"',
    )
    expect(ran).toEqual(['first', 'nightly'])
  })
  test('at the end of a run, and for as long as the job is held: that is told, and nothing else ends by it', async () => {
    let tries = 0
    const own: JobQueue = {
      ...memoryQueue(),
      complete: async () => {
        // The second time each lease is over.
        if (++tries > 3) setSystemTime(Date.now() + 100_000)
        throw new Error('gone')
      },
    }
    const said = await heard(async () => {
      expect(await drain(await started(own), {}, 1)).toEqual([])
    }).finally(() => setSystemTime())
    expect(tries).toBe(6)
    expect(ran).toEqual(['first', 'mail', 'report'])
    expect(said).toEqual(ran.map((name) => `[fyrqo] job ${name}: the queue failed: Error: gone`))
  })
  test('at the end of a run, until the server stops: it is noted then, and nobody runs the job again', async () => {
    const queue = memoryQueue()
    let [away, noted] = [true, 0]
    const own: JobQueue = {
      ...queue,
      complete: async (id) => {
        if (away) throw new Error('away')
        noted++
        return queue.complete(id)
      },
    }
    const { rt } = runtime({ once: job({ run() {} }) }, { options: { driver: own } })
    const runner = startRunner(rt, { platform: {}, poll: 5 })
    await rt.client({}).send('once')
    await Bun.sleep(50)
    away = false
    await runner.stop(10)
    expect(noted).toBe(1)
    expect(await queue.claim('once', 1, Date.now(), Date.now() + 1000)).toEqual([])
  })
  test('that gives a job twice: a stop waits for both runs', async () => {
    const ends = [20, 60]
    const done: number[] = []
    const queue = memoryQueue()
    const own: JobQueue = {
      ...queue,
      claim: async (...input) => (await queue.claim(...input)).flatMap((one) => [one, { ...one }]),
    }
    const slow = job({
      concurrency: 2,
      run: async () => {
        const ms = ends.shift() ?? 0
        await Bun.sleep(ms)
        done.push(ms)
      },
    })
    const { rt } = runtime({ slow }, { options: { driver: own } })
    const runner = startRunner(rt, { platform: {}, poll: 1000 })
    await rt.client({}).send('slow')
    for (let i = 0; i < 100 && done.length < 1; i++) await Bun.sleep(5)
    await runner.stop(1000)
    expect(done).toEqual([20, 60])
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
      timestamp: new Date(),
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

test('expired leases count toward the declared run limit, and handleError hears of the last one', async () => {
  let calls = 0
  const reports: { error: string; ctx: JobContext }[] = []
  const mail = job({
    ...quick,
    run() {
      calls++
    },
  })
  const { rt } = runtime(
    { mail },
    { report: (error, ctx) => void reports.push({ error: String(error), ctx }) },
  )
  await rt.client({}, 'req-1').send('mail')
  const now = Date.now() + 10
  for (let i = 0; i < 2; i++)
    expect(await rt.queue.claim('mail', 1, now + i, now + i + 1)).toHaveLength(1)
  const [jobRecord] = await rt.queue.claim('mail', 1, now + 2, now + 100)
  if (!jobRecord) throw new Error('missing job')
  await rt.run(jobRecord, {})
  expect(calls).toBe(0)
  expect(await rt.queue.failed(10)).toHaveLength(1)
  expect(reports).toHaveLength(1)
  expect(reports[0]?.error).toContain('expired lease')
  expect(reports[0]?.ctx).toMatchObject({
    requestId: 'req-1',
    job: { id: jobRecord.id, name: 'mail', attempts: 2 },
  })
})
