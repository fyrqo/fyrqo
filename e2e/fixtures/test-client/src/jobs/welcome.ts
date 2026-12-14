import { job, s } from 'fyrqo/jobs'

/** Notes when a visitor was welcomed: what `e2e/test-client.test.ts` sends and runs on both runtimes. */
export default job({
  payload: s.object({ name: s.string() }),
  async run(ctx, payload) {
    await ctx.kv.set(`welcomed:${payload.name}`, Date.now())
  },
})
