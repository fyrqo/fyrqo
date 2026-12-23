import { json, type RequestContext } from 'fyrqo/server'

export const guard = (ctx: RequestContext) => ctx.session.get('role') === 'admin'

export const GET = () => json({ users: 2 })
