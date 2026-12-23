import { json, type RequestContext } from 'fyrqo/server'

export const GET = (ctx: RequestContext<'/api/users/[id]'>) =>
  json({ id: ctx.params.id, name: 'Ada' })
