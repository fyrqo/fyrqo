import { error, json, type RequestContext } from 'fyrqo/server'

/** Sends to the visitors of the channel `desk` (`src/channels/desk.ts`), or closes their connections. */
export async function POST(ctx: RequestContext) {
  const text = ctx.url.searchParams.get('text') ?? 'Hello'
  const what = ctx.url.searchParams.get('do')
  if (what === 'all') ctx.channels.desk.broadcast('note', text)
  else if (what === 'close') ctx.channels.desk.to('desk').close(error(403, text))
  else ctx.channels.desk.to('desk').emit('note', text)
  return json({ sent: true })
}
