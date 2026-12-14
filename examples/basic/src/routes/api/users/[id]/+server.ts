import { implement, problem, route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'
import { getUser, User } from '../../../../contracts/users.ts'

/** A validated, documented endpoint, implementing its contract: the same checks and problem responses on both runtimes. */
export const GET = implement(getUser, async (_ctx, { params, query }) => {
  if (params.id === '00000000-0000-0000-0000-000000000000')
    return problem(404, { detail: `No user ${params.id}` })
  const roles = query.expand ? ['viewer'] : []
  return json({ id: params.id, name: 'Ada', roles, limit: query.limit })
})

export const PUT = route(
  {
    summary: 'Update a user',
    tags: ['users'],
    params: s.object({ id: s.string().uuid() }),
    body: s
      .object({ name: s.string().min(1).max(40), email: s.string().email().optional() })
      .strict(),
    responses: { 200: User },
  },
  async (_ctx, { params, body }) => json({ id: params.id, name: body.name, roles: [] }),
)
