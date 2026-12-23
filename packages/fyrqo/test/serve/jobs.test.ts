import { expect, spyOn, test } from 'bun:test'
import { type Database, sqlite } from '#data'
import { databaseQueue, type JobQueue, jobsHost, memoryQueue } from '#jobs'
import { job } from '../../src/jobs/job.ts'
import { parseArgs, withDeployArgs } from '../../src/serve/args.ts'
import { serveJobsOnly } from '../../src/serve/jobs.ts'
import { createServer } from '../../src/serve/server.ts'
import { drainAndClose } from '../../src/serve/shutdown.ts'
import { createHandler } from '../../src/server/handler.ts'
import { serverLifecycle } from '../../src/server/plugins.ts'

test('--jobs, then FYRQO_JOBS, then server.jobs, then on', () => {
  expect(parseArgs(['--jobs', 'only'])).toEqual({ jobs: 'only' })
  expect(parseArgs(['--jobs=off'])).toEqual({ jobs: 'off' })
  expect(() => parseArgs(['--jobs', 'sometimes'])).toThrow('--jobs must be on, off or only')
  const saved = process.env.FYRQO_JOBS
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    delete process.env.FYRQO_JOBS
    expect(withDeployArgs({}).jobs).toBe('on')
    expect(withDeployArgs({ jobs: 'off' }).jobs).toBe('off')
    process.env.FYRQO_JOBS = 'only'
    expect(withDeployArgs({ jobs: 'off' }).jobs).toBe('only')
    expect(withDeployArgs({ jobs: 'off' }, ['--jobs', 'on']).jobs).toBe('on')
    process.env.FYRQO_JOBS = 'never'
    expect(withDeployArgs({ jobs: 'off' }).jobs).toBe('off')
    expect(String(warn.mock.calls[0]?.[0])).toContain('FYRQO_JOBS="never" is not on, off or only')
  } finally {
    warn.mockRestore()
    if (saved === undefined) delete process.env.FYRQO_JOBS
    else process.env.FYRQO_JOBS = saved
  }
})

test('a server that still gets FYRQO_MODE, which kept the pages off it, says that it does nothing', () => {
  const saved = process.env.FYRQO_MODE
  try {
    process.env.FYRQO_MODE = 'api'
    expect(withDeployArgs({}).notes).toEqual([
      expect.stringMatching(/FYRQO_MODE is gone.*FYRQO_ROUTES_INCLUDE/),
    ])
    process.env.FYRQO_MODE = ''
    expect(withDeployArgs({}).notes).toEqual([])
  } finally {
    if (saved === undefined) delete process.env.FYRQO_MODE
    else process.env.FYRQO_MODE = saved
  }
})

test('a stop waits for what the audit and handleError hooks still do, those of a job too', async () => {
  const told: string[] = []
  const later = async (what: string): Promise<void> => {
    await Bun.sleep(50)
    told.push(what)
  }
  let failing = (): void => {}
  const running = new Promise<void>((resolve) => {
    failing = resolve
  })
  const server = createServer(
    createHandler({
      manifest: { islands: {}, loader: '' },
      routes: [
        {
          id: '/refund',
          pattern: '/refund',
          layouts: [],
          endpoint: {
            GET: async (ctx) => {
              ctx.audit('order.refunded', { order: 7 })
              await ctx.jobs.send('mail', {})
              return new Response('refunded')
            },
          },
        },
      ],
      hooks: {
        audit: (e) => later(e.event),
        handleError: ({ where }) => later(where),
      },
      jobs: {
        modules: {
          mail: job({
            retry: { attempts: 1 },
            run: async () => {
              failing()
              // Fails while the server is already stopping.
              await Bun.sleep(20)
              throw new Error('down')
            },
          }),
        },
        host: jobsHost,
      },
    }),
  )
  const error = spyOn(console, 'error').mockImplementation(() => {})
  try {
    expect((await server.fetch(new Request('http://x/refund'))).status).toBe(200)
    await running
    server.drain()
    await server.idle()
    expect(told).toEqual(['order.refunded', 'job'])
  } finally {
    error.mockRestore()
  }
})

test('a server is not ready while the queue of its jobs is away, and is again when it is back', async () => {
  const queue = memoryQueue()
  let away = false
  const own: JobQueue = {
    ...queue,
    claim: async (...input) => {
      if (away) throw new Error('connection reset')
      return queue.claim(...input)
    },
  }
  const server = createServer(
    createHandler({
      manifest: { islands: {}, loader: '' },
      routes: [],
      hooks: { drivers: { queue: () => own } },
      options: { jobs: { poll: 5 } },
      jobs: { modules: { mail: job({ run() {} }) }, host: jobsHost },
    }),
    { health: true },
  )
  const answer = async () => {
    const response = await server.fetch(new Request('http://x/_fyrqo/ready'))
    return [response.status, await response.json()]
  }
  /** The answer, once its status is `status`. */
  const turned = async (status: number) => {
    for (let i = 0; i < 200 && (await answer())[0] !== status; i++) await Bun.sleep(5)
    return answer()
  }
  const error = spyOn(console, 'error').mockImplementation(() => {})
  try {
    expect(await turned(200)).toEqual([200, { status: 'ready' }])
    away = true
    expect(await turned(503)).toEqual([503, { status: 'no queue' }])
    away = false
    expect(await turned(200)).toEqual([200, { status: 'ready' }])
  } finally {
    error.mockRestore()
    server.drain()
    await server.idle()
  }
})

test('a stop gives back the jobs it cuts off, and leaves onStop its time', async () => {
  for (const only of [false, true]) {
    const db = sqlite(':memory:')
    // As over a network.
    const later = async <T>(run: () => Promise<T>): Promise<T> => {
      await Bun.sleep(20)
      return run()
    }
    const far: Database = {
      query: (...input) => later(() => db.query(...input)),
      run: (...input) => later(() => db.run(...input)),
    }
    const now = Date.now()
    const report = { id: 'j1', name: 'report', attempts: 0, runAt: now, createdAt: now }
    await databaseQueue(db).push(report)
    let began = (): void => {}
    const begins = new Promise<void>((resolve) => {
      began = resolve
    })
    let stopped = false
    const app = createHandler({
      manifest: { islands: {}, loader: '' },
      routes: [],
      hooks: {
        drivers: { queue: () => databaseQueue(far) },
        onStop: async () => {
          await Bun.sleep(50)
          stopped = true
        },
      },
      lifecycle: serverLifecycle,
      options: { jobs: { poll: 5 } },
      jobs: {
        modules: {
          report: job({
            timeout: '2m',
            run() {
              began()
              return new Promise(() => {})
            },
          }),
        },
        host: jobsHost,
      },
    })
    if (only) {
      const running = await serveJobsOnly(app, { shutdown: { signals: false, timeout: 600 } })
      await begins
      await running.stop()
    } else {
      const server = createServer(app)
      await server.start()
      await begins
      await drainAndClose(
        server,
        600,
        async () => {},
        () => {},
      )
    }
    // What another instance finds at once.
    const found = await databaseQueue(db).claim('report', 1, Date.now(), Date.now() + 1000)
    expect(found.map((job) => [job.id, job.attempts])).toEqual([['j1', 1]])
    expect(stopped).toBe(true)
  }
})
