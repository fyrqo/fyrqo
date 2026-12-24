import { endSessions, error, json, type RequestContext } from 'fyrqo/server'

/** Who is signed in on this device. */
export function GET(ctx: RequestContext) {
  return json({ user: ctx.session.get('user') ?? null })
}

/** Signs in, and says whose session it is. A demo: an app checks a password or a passkey first. */
export async function POST(ctx: RequestContext) {
  const user = ctx.url.searchParams.get('user') ?? ''
  await ctx.session.regenerate({ owner: user })
  ctx.session.set('user', user)
  return json({ user: ctx.session.get('user') })
}

/** After a new password: this session stays, those on the other devices end. */
export async function PUT(ctx: RequestContext) {
  if (!ctx.session.has('user')) throw error(401)
  await ctx.session.regenerate({ others: 'end' })
  return json({ user: ctx.session.get('user') })
}

/** Signs out: here, or with `?everywhere` on every device. */
export function DELETE(ctx: RequestContext) {
  ctx.session.destroy({ everywhere: ctx.url.searchParams.get('everywhere') !== null })
  return json({ user: null })
}

/** Ends the sessions of somebody else. An app checks here who may. */
export async function PATCH(ctx: RequestContext) {
  const user = ctx.url.searchParams.get('user') ?? ''
  await endSessions(ctx, user)
  return json({ ended: user })
}
