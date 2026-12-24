import { expect, spyOn, test } from 'bun:test'
import { type JobQueue, jobsHost, memoryQueue } from '#jobs'
import { json } from '#server'
import { job } from '../../src/jobs/job.ts'
import { createHandler } from '../../src/server/handler.ts'

const manifest = { islands: {}, loader: '' }

/** A platform whose background tasks the test awaits. */
function platform(env: Record<string, string> = {}): {
  env: Record<string, string>
  waitUntil(task: Promise<unknown>): void
  settled(): Promise<unknown>
} {
  const tasks: Promise<unknown>[] = []
  return {
    env,
    waitUntil: (task) => {
      tasks.push(task)
    },
    settled: async () => {
      // A task can start others (a run's retry): wait until none is added.
      for (let n = 0; n !== tasks.length; ) {
        n = tasks.length
        await Promise.all(tasks)
      }
    },
  }
}

test('ctx.jobs.send queues a job that runs after the response; a failed run reaches handleError', async () => {
  const ran: unknown[] = []
  const errors: { where: string; job?: unknown; status: number }[] = []
  const handler = createHandler({
    manifest,
    routes: [
      {
        id: '/api',
        pattern: '/api',
        layouts: [],
        endpoint: {
          POST: async (ctx) => json({ id: await ctx.jobs.send('email', { to: 'a@b.c' }) }),
          PUT: async (ctx) => json({ id: await ctx.jobs.send('flaky', {}) }),
        },
      },
    ],
    hooks: {
      handleError: (input) => {
        errors.push({
          where: input.where,
          status: input.status,
          ...('job' in input ? { job: input.job } : {}),
        })
      },
    },
    jobs: {
      modules: {
        email: job({
          run: (ctx, payload) => {
            ran.push({ payload, attempt: ctx.job.attempt })
          },
        }),
        flaky: job({
          retry: { attempts: 1 },
          run: () => {
            throw new Error('down')
          },
        }),
      },
      host: jobsHost,
    },
  })
  const p = platform()
  const res = await handler(new Request('http://localhost/api', { method: 'POST' }), p)
  const { id } = await res.json()
  expect(typeof id).toBe('string')
  await p.settled()
  expect(ran).toEqual([{ payload: { to: 'a@b.c' }, attempt: 1 }])
  await handler(new Request('http://localhost/api', { method: 'PUT' }), p)
  await p.settled()
  expect(errors).toHaveLength(1)
  expect(errors[0]).toMatchObject({
    where: 'job',
    status: 500,
    job: { name: 'flaky', attempt: 1, attempts: 1 },
  })
})

test("`drivers.queue`: the app's own queue holds its jobs, made once the host's bindings are known", async () => {
  const pushed: string[] = []
  const made: unknown[] = []
  const app = (queue: (input: { env: Record<string, unknown> }) => JobQueue, driver?: 'database') =>
    createHandler({
      manifest,
      routes: [
        {
          id: '/api',
          pattern: '/api',
          layouts: [],
          endpoint: { POST: async (ctx) => json({ id: await ctx.jobs.send('email') }) },
        },
      ],
      hooks: { drivers: { queue } },
      jobs: { modules: { email: job({ run() {} }) }, host: jobsHost },
      ...(driver ? { options: { jobs: { driver } } } : {}),
    })
  const own = ({ env }: { env: Record<string, unknown> }): JobQueue => {
    made.push(env.BROKER)
    const queue = memoryQueue()
    return {
      ...queue,
      push: (job) => {
        pushed.push(job.name)
        return queue.push(job)
      },
    }
  }
  const said = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const handler = app(own)
    expect([handler.jobs?.driver, made, said.mock.calls]).toEqual(['custom', [], []])
    const p = platform({ BROKER: 'nats://one' })
    for (let n = 0; n < 2; n++)
      await handler(new Request('http://localhost/api', { method: 'POST' }), p)
    await p.settled()
    expect([made, pushed]).toEqual([['nats://one'], ['email', 'email']])
    // The option that names a queue too is replaced, and said so.
    app(own, 'database')
    expect(said.mock.calls).toEqual([
      ['[fyrqo] `jobs.driver` in fyrqo.config.ts is replaced by `drivers.queue` in src/hooks.ts'],
    ])
  } finally {
    said.mockRestore()
  }
})

test('a queue that fails behind a request is told, also on a host that waits for nothing', async () => {
  const queue: JobQueue = {
    ...memoryQueue(),
    claim: async () => {
      throw new Error('the broker is away')
    },
  }
  const handler = createHandler({
    manifest,
    routes: [
      {
        id: '/api',
        pattern: '/api',
        layouts: [],
        endpoint: { POST: async (ctx) => json({ id: await ctx.jobs.send('email') }) },
      },
    ],
    hooks: { drivers: { queue } },
    jobs: { modules: { email: job({ run() {} }) }, host: jobsHost },
  })
  const said = spyOn(console, 'error').mockImplementation(() => {})
  try {
    const answer = await handler(new Request('http://localhost/api', { method: 'POST' }), {})
    expect(answer.status).toBe(200)
    for (let i = 0; i < 100 && said.mock.calls.length === 0; i++) await Bun.sleep(5)
    expect(said.mock.calls.map((line) => line.join(' '))).toEqual([
      '[fyrqo] jobs: the queue failed: Error: the broker is away',
    ])
  } finally {
    said.mockRestore()
  }
})

test('an app without jobs: ctx.jobs.send rejects and says why', async () => {
  const handler = createHandler({
    manifest,
    routes: [
      {
        id: '/api',
        pattern: '/api',
        layouts: [],
        endpoint: {
          GET: async (ctx) => {
            const error = await ctx.jobs.send('x', {}).catch((e: Error) => e.message)
            return json({ error, failed: await ctx.jobs.failed() })
          },
        },
      },
    ],
  })
  const body = await (await handler(new Request('http://localhost/api'))).json()
  expect(body.error).toContain('this app has no jobs')
  expect(body.failed).toEqual([])
})

test('the cron path ticks the schedules with the bearer secret, and is not there without one', async () => {
  let runs = 0
  const handler = createHandler({
    manifest,
    routes: [],
    jobs: {
      modules: {
        every: job({
          schedule: '* * * * *',
          run: () => {
            runs++
          },
        }),
      },
      host: jobsHost,
    },
  })
  const url = 'http://localhost/_fyrqo/jobs/cron'
  const none = await handler(new Request(url), platform())
  expect(none.status).toBe(404)
  const p = platform({ CRON_SECRET: 's3cret' })
  const denied = await handler(new Request(url, { headers: { authorization: 'Bearer nope' } }), p)
  expect(denied.status).toBe(401)
  const ok = await handler(new Request(url, { headers: { authorization: 'Bearer s3cret' } }), p)
  expect(ok.status).toBeLessThan(300)
  await p.settled()
  expect(runs).toBe(1)
})

test('an app’s own queue that other apps use too: its jobs have their names there, and it hears of nobody else’s', async () => {
  const queue = memoryQueue()
  const names = async () => ['web/mail', 'billing/mail', 'gone'].map((name) => ({ name, jobs: 1 }))
  const handler = createHandler({
    manifest,
    routes: [],
    hooks: { drivers: { queue: () => ({ ...queue, names }) } },
    jobs: {
      modules: { mail: job({ run() {} }) },
      host: jobsHost,
      names: { mail: 'web/mail' },
      others: ['billing/mail'],
    },
  })
  handler.jobs?.queueOnly()
  await handler.jobs?.client(platform()).send('mail')
  expect(await queue.claim('web/mail', 5, Date.now(), Date.now() + 1000)).toHaveLength(1)
  const known = await handler.jobs?.runtime.queue.names?.(Date.now())
  expect(known?.map(({ name }) => name)).toEqual(['mail', 'gone'])
})

test('a job that runs behind a request gets the host, nothing of the visitor who sent it or something else', async () => {
  const seen: unknown[] = []
  const handler = createHandler({
    manifest,
    routes: [
      {
        id: '/api',
        pattern: '/api',
        layouts: [],
        endpoint: { POST: async (ctx) => json({ id: await ctx.jobs.send('who', {}) }) },
      },
    ],
    jobs: {
      modules: { who: job({ schedule: '* * * * *', run: (ctx) => void seen.push(ctx.platform) }) },
      host: jobsHost,
    },
  })
  const p = platform({ CRON_SECRET: 's3cret' })
  const visitor = { ...p, clientAddress: '192.0.2.7', cf: { country: 'NO' }, tls: { peer: {} } }
  await handler(new Request('http://localhost/api', { method: 'POST' }), visitor)
  const headers = { authorization: 'Bearer s3cret' }
  await handler(new Request('http://localhost/_fyrqo/jobs/cron', { headers }), visitor)
  await p.settled()
  const host = { env: { CRON_SECRET: 's3cret' }, waitUntil: expect.any(Function) }
  expect(seen).toEqual([host, host])
})
