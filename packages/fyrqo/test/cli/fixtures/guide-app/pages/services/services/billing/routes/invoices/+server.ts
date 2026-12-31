import { route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'

const body = s.object({ customer: s.string(), total: s.number() })

export const POST = route(
  { body, responses: { 201: s.object({ id: s.string() }) } },
  async () => json({ id: '1' }, { status: 201 }),
)
