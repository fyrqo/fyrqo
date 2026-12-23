import type { RequestContext } from 'fyrqo'
import { json } from 'fyrqo/server'

export async function GET(ctx: RequestContext) {
  const votes = (await ctx.kv.get<number>('votes')) ?? 0
  const made = (await ctx.kv.get<number>('made')) ?? 0
  return json({ votes, made })
}

export async function POST(ctx: RequestContext) {
  const votes = ((await ctx.kv.get<number>('votes')) ?? 0) + 1
  await ctx.kv.set('votes', votes)
  return json({ votes })
}
