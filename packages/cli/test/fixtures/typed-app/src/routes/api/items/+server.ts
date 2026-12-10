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
