import { json, type RequestContext } from 'fyrqo/server'

/** Sends the `welcome` job, five minutes from now. */
export async function POST(ctx: RequestContext) {
  const body = await ctx.request.json()
  const id = await ctx.jobs.send('welcome', { name: body.name }, { delay: '5m' })
  return json({ id })
}

/** When `?name=` was welcomed, and the time the server reads. */
export async function GET(ctx: RequestContext) {
  const welcomed = await ctx.kv.get(`welcomed:${ctx.url.searchParams.get('name')}`)
  return json({ welcomed: welcomed ?? null, now: Date.now() })
}
