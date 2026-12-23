import { route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'

const Invoice = s.object({ id: s.string(), total: s.integer() })

export const GET = route(
  { params: s.object({ id: s.string() }), responses: { 200: Invoice } },
  ({ params }) => json({ id: params.id, total: 29 }),
)
