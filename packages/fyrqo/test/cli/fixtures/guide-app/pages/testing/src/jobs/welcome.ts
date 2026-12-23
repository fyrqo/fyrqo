import { job } from 'fyrqo/jobs'
import { s } from 'fyrqo/openapi'

export default job({
  payload: s.object({ email: s.string() }),
  run: (ctx, { email }) => ctx.kv.set(`welcomed:${email}`, true),
})
