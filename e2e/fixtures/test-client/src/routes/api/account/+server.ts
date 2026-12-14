import { error, json, type RequestContext } from 'fyrqo/server'

/** Who is signed in. */
export function GET(ctx: RequestContext) {
  return json({ user: ctx.session.get('user') ?? null, role: ctx.session.get('role') ?? null })
}

/** Signs in: a new session id, then who it is. */
export async function POST(ctx: RequestContext) {
  let body: { name?: unknown }
  try {
    body = await ctx.request.json()
  } catch {
    throw error(400, 'Send JSON: { "name": "..." }')
  }
  if (typeof body.name !== 'string' || body.name === '') throw error(400, '`name` is required')
  await ctx.session.regenerate()
  ctx.session.set('user', body.name)
  ctx.session.set('role', 'member')
  return json({ user: body.name })
}

/** Signs out. */
export function DELETE(ctx: RequestContext) {
  ctx.session.destroy()
  return json({ user: null })
}
