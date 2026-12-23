import { route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'

export const POST = route({ body: s.object({ sku: s.string() }) }, (_ctx, { body }) =>
  json({ sku: body.sku }, { status: 201 }),
)
