import { expect, spyOn, test } from 'bun:test'
import { jobsHost } from '#jobs'
import { job } from '../../src/jobs/job.ts'
import { parseArgs, withDeployArgs } from '../../src/serve/args.ts'
import { createServer } from '../../src/serve/server.ts'
import { createHandler } from '../../src/server/handler.ts'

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
