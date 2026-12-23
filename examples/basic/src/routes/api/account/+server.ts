import { error, json, type RequestContext } from 'fyrqo/server'

/** Sign-in attempts per client address: past 10 a minute, a 429 before the handler runs. */
export const rateLimit = { limit: 10, window: 60 }

/** Who is signed in: `ctx.session`, read and written the same way on both runtimes. */
export function GET(ctx: RequestContext) {
  return json({ user: ctx.session.get('user') ?? null, isNew: ctx.session.isNew })
}

/**
 * Sign in: a new session id first (no session fixation), then who it is. A demo, so it believes the name and the role
 * it is sent. An app checks a password or a passkey here first, and reads the role from its own data.
 */
export async function POST(ctx: RequestContext) {
  let body: { name?: unknown; role?: unknown }
  try {
    body = await ctx.request.json()
  } catch {
    throw error(400, 'Send JSON: { "name": "...", "role": "..." }')
  }
  if (typeof body.name !== 'string' || body.name === '') throw error(400, '`name` is required')
  await ctx.session.regenerate()
  ctx.session.set('user', body.name)
  ctx.session.set('role', body.role === 'admin' ? 'admin' : 'member')
  ctx.cookies.set('signed-in', '1', { httpOnly: false, maxAge: 3600 })
  return json({ user: body.name, authAge: ctx.session.authAge() })
}

/** Sign out. */
export function DELETE(ctx: RequestContext) {
  ctx.session.destroy()
  ctx.cookies.delete('signed-in')
  return json({ user: null })
}
