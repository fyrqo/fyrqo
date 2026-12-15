import { route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'

const Item = s.object({ id: s.integer(), name: s.string() })

export const POST = route(
  { body: s.object({ name: s.string() }), responses: { 201: Item } },
  async (_ctx, { body }) => json({ id: 1, name: body.name }, { status: 201 }),
)

export const GET = route({ query: s.object({ limit: s.integer().default(10) }) }, async (_ctx, { query }) =>
  json({ limit: query.limit }),
)

/** A method's own hook: what it returns is typed on the handler's `ctx.locals`, with the global hooks' too. */
const stamp = (_ctx: unknown, { body }: { body: { name: string } }) => ({
  locals: { stamped: body.name.length },
})

export const PATCH = route({ body: s.object({ name: s.string() }), before: [stamp] }, async (ctx) => {
  const stamped: number = ctx.locals.stamped
  const name: string = ctx.locals.user.name
  // @ts-expect-error: no hook adds `stampd`, so it is `unknown`
  ctx.locals.stampd.toFixed()
  return json({ stamped, name })
})
