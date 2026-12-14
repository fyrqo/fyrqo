import { json, type RequestContext } from 'fyrqo/server'

/** A route's hook typed with the route's own context: it reads params, so typing it needs no locals. */
const owner = (ctx: RequestContext<'/api/users/[id]'>) => ({ locals: { owner: ctx.params.id } })

/** One that returns one of two shapes: either may be there. */
const role = (ctx: RequestContext) =>
  ctx.url.searchParams.has('admin') ? { locals: { role: 'admin' } } : { locals: { guest: true } }

export const before = [owner, role]

export function GET(ctx: RequestContext<'/api/users/[id]'>) {
  const owner: string = ctx.locals.owner
  return json({ id: owner, name: ctx.locals.user.name })
}

export function DELETE() {
  return new Response(null, { status: 204 })
}
