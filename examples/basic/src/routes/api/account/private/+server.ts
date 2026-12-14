import { json, type RequestContext, redirect } from 'fyrqo/server'

/** Signed-in visitors only: anyone else is sent to the home page. */
export function guard(ctx: RequestContext) {
  if (!ctx.session.has('user')) throw redirect('/', 303)
}

export function GET(ctx: RequestContext) {
  return json({ user: ctx.session.get('user'), theme: ctx.cookies.get('theme') ?? 'light' })
}
