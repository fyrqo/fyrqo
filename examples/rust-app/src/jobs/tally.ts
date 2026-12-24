import { job, s } from 'fyrqo/jobs'

/** Counts in `kvs.scratch`, or fails: scripts/parity-operations.ts reads its runs from the metrics of both servers. */
export default job({
  payload: s.object({ fail: s.boolean() }),
  retry: { attempts: 2, minDelay: 1, backoff: 'fixed' },
  async run(ctx, { fail }) {
    if (fail) throw new Error('told to fail')
    await ctx.kvs.scratch.set('tally', ctx.job.id, { ttl: 30 })
  },
})
