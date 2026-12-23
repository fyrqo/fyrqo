import { route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'

export const POST = route({ body: s.object({ email: s.string() }) }, async (ctx, { body }) => {
  await ctx.jobs.send('welcome', { email: body.email }, { delay: '10m' })
  return json({ ok: true }, { status: 201 })
})
