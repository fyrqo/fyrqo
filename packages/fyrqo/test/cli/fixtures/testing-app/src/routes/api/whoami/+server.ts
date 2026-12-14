import { json, type RequestContext } from 'fyrqo/server'

export function GET(ctx: RequestContext) {
  return json({ user: ctx.session.get('user') ?? null, authAge: ctx.session.authAge() ?? null })
}
