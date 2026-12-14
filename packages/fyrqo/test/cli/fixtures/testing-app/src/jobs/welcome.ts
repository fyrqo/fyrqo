import { job, s } from 'fyrqo/jobs'

export default job({
  payload: s.object({ email: s.string() }),
  async run(ctx, { email }) {
    await ctx.kv.set(`welcomed:${email}`, true)
  },
})
