import { json, type RequestContext } from 'fyrqo/server'

/** Admins only: anyone else gets a 403. */
export const guard = (ctx: RequestContext) => ctx.session.get('role') === 'admin'

export function GET(ctx: RequestContext) {
  return json({ admin: ctx.session.get('user') })
}
