import { json, type RequestContext } from 'fyrqo/server'

export function GET(ctx: RequestContext<'/api/users/[id]'>) {
  return json({ id: ctx.params.id, name: 'Ada' })
}

export function DELETE() {
  return new Response(null, { status: 204 })
}
