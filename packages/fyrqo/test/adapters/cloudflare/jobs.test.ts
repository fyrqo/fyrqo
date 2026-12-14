import { expect, test } from 'bun:test'
import { addJobs } from '../../../src/adapters/cloudflare/jobs.ts'
import { workerEntry } from '../../../src/adapters/cloudflare/worker.ts'

test("the jobs' crons join the app's own, and the jobs queue gets a producer and a consumer", () => {
  const app = {
    name: 'shop',
    triggers: { crons: ['0 3 * * *'] },
    queues: {
      producers: [{ binding: 'EMAILS', queue: 'emails' }],
      consumers: [{ queue: 'emails' }],
    },
  }
  const { config, added, notes } = addJobs(app, {
    crons: ['0 3 * * *', '15 * * * *'],
    queue: { name: 'shop-jobs', binding: 'FYRQO_JOBS_QUEUE', retries: 5 },
  })
  expect(added).toEqual(['15 * * * *'])
  expect(config.triggers).toEqual({ crons: ['0 3 * * *', '15 * * * *'] })
  expect(config.queues).toEqual({
    producers: [
      { binding: 'EMAILS', queue: 'emails' },
      { binding: 'FYRQO_JOBS_QUEUE', queue: 'shop-jobs' },
    ],
    consumers: [{ queue: 'emails' }, { queue: 'shop-jobs', max_retries: 5 }],
  })
  expect(notes.join('\n')).toContain('wrangler queues create shop-jobs')
  // The app's own config is not changed, and what it already has is kept as written.
  expect(app.triggers.crons).toEqual(['0 3 * * *'])
  const again = addJobs(config, {
    crons: ['15 * * * *'],
    queue: { name: 'shop-jobs', binding: 'FYRQO_JOBS_QUEUE', retries: 5 },
  })
  expect(again.added).toEqual([])
  expect(again.config.queues).toEqual(config.queues)
})

test("the Worker ticks the jobs on their crons, hands the app's own crons and queues to src/worker.ts", () => {
  const entry = workerEntry(
    '/app/src/worker.ts',
    { classes: [], handlers: ['queue', 'scheduled'] },
    '',
    { crons: ['15 * * * *'], queue: 'shop-jobs' },
  )
  expect(entry).toContain(
    'ctx.waitUntil(handler.jobs.scheduled(controller.scheduledTime, platform))',
  )
  expect(entry).toContain(
    'if (!["15 * * * *"].includes(controller.cron)) return user.scheduled(controller, env, ctx)',
  )
  expect(entry).toContain(
    'if (batch.queue === "shop-jobs") return handler.jobs.consume(batch, { env, ctx })',
  )
  expect(entry).toContain('return user.queue(batch, env, ctx)')
  const alone = workerEntry(undefined, { classes: [], handlers: [] }, '', { crons: ['0 2 * * *'] })
  expect(alone).toContain('scheduled(controller, env, ctx)')
  expect(alone).not.toContain('queue(batch')
  expect(alone).not.toContain('user.')
})
