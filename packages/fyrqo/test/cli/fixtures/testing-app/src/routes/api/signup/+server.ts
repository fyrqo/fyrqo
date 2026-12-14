import { json, type RequestContext } from 'fyrqo/server'

export async function POST(ctx: RequestContext) {
  const { email } = await ctx.request.json()
  await ctx.jobs.send('welcome', { email }, { delay: '10m' })
  return json({ ok: true })
}

export async function GET(ctx: RequestContext) {
  const email = ctx.url.searchParams.get('email')
  return json({ welcomed: (await ctx.kv.get(`welcomed:${email}`)) ?? false, nightly: (await ctx.kv.get('nightly')) ?? 0 })
}
