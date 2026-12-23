import type { RequestContext } from 'fyrqo/server'

export async function POST(ctx: RequestContext) {
  const { guest } = await ctx.request.json()
  await ctx.session.regenerate()
  ctx.session.set('guest', String(guest))
  return new Response(null, { status: 204 })
}
