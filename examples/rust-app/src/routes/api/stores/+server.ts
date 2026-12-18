import { json, type RequestContext } from 'fyrqo/server'

/** Exercise the named TypeScript driver in dev and the crate's factory in the native build. */
export async function POST(ctx: RequestContext) {
  const key = ctx.requestId
  await ctx.kvs.scratch.set(key, 'ready', { ttl: 30 })
  const result = await ctx.kvs.scratch.get(key)
  await ctx.kvs.scratch.delete(key)
  return json({ result })
}
