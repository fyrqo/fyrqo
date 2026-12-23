import { error, json, type RequestContext } from 'fyrqo/server'

export async function GET(ctx: RequestContext) {
  const id = ctx.session.get('userId')
  if (!id) throw error(401)
  return json({ id, name: 'Ada' })
}
