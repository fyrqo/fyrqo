import { contract, implement, problem, route, s } from 'fyrqo/openapi'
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

/** A `route()` that describes its body only: the params are those of the path. Its `ctx` has the hooks' locals. */
export const PATCH = route(
  { body: s.object({ name: s.string() }) },
  async (ctx: RequestContext<'/api/users/[id]'>, { body }) => {
    const owner: string = ctx.locals.owner
    return json({ renamed: body.name + owner })
  },
)

const invite = contract({
  method: 'POST',
  path: '/api/users/[id]',
  body: s.object({ email: s.string(), days: s.integer().default(7) }),
  responses: { 201: s.object({ until: s.integer() }) },
})
export const POST = implement(
  invite,
  async (ctx: RequestContext<'/api/users/[id]'>, { body }) => {
    const owner: string = ctx.locals.owner
    if (!owner) return problem(404)
    return json({ until: body.days }, { status: 201 })
  },
)

export function DELETE() {
  return new Response(null, { status: 204 })
}
