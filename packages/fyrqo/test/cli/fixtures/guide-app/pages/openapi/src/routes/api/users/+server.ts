import { route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'

const body = s.object({ name: s.string() })

export const POST = route({ body, responses: { 201: body } }, (_ctx, input) =>
  json(input.body, { status: 201 }),
)
