import { s } from 'fyrqo/openapi'
import { type Conn, channel } from 'fyrqo/realtime'
import { error, type RequestContext, sleep } from 'fyrqo/server'
import { live } from '../live.ts'

export const contract = channel({ server: { news: s.object({ guest: s.string() }) } })

async function member(ctx: RequestContext) {
  const guest = ctx.session.get('guest')
  if (!guest) throw error(401, 'Sign in first')
  return { locals: { member: guest } }
}

export const before = [member]

/** Two messages: at once, and later to the guest's own room. */
export async function join(conn: Conn) {
  const guest = String(conn.locals.member)
  live(1)
  conn.join(guest)
  conn.emit('news', { guest })
  await sleep(10)
  conn.to(guest).emit('news', { guest: `later ${guest}` })
}

export async function leave() {
  live(-1)
}
