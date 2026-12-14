import { job } from 'fyrqo/jobs'

export default job({
  schedule: '0 2 * * *',
  async run(ctx) {
    await ctx.kv.set('nightly', ((await ctx.kv.get<number>('nightly')) ?? 0) + 1)
  },
})
