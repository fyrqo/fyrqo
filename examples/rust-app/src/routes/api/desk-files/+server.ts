import { json, type RequestContext } from 'fyrqo/server'
import { fileOf } from '../../../lib/desk.ts'

/** A large file, whose length goes with it, and a stream that notes who has ended it. Both stay JavaScript. */
export async function GET(ctx: RequestContext) {
  if (ctx.url.searchParams.has('seen')) return json(await ctx.kv.get('desk-files'))
  return fileOf(ctx)
}

/** Compiled: it runs in the server, on the answer that the JavaScript gave, and can drop its body. */
async function changed({ ctx, response }: { ctx: RequestContext; response: Response }) {
  const does = ctx.url.searchParams.get('after')
  if (does === 'header') response.headers.set('x-after', 'yes')
  if (does === 'replace') return new Response('short', { headers: { 'x-after': 'instead' } })
}

export const after = [changed]
