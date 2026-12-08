import { Problem, problem, route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'

const User = s
  .object({
    id: s.string().uuid(),
    name: s.string(),
    roles: s.array(s.enum(['admin', 'editor', 'viewer'])),
  })
  .named('User')

/** A validated, documented endpoint: the same checks and problem responses on both runtimes. */
export const GET = route(
  {
    summary: 'Get a user',
    tags: ['users'],
    params: s.object({ id: s.string().uuid().describe('The user id') }),
    query: s.object({
      expand: s.array(s.enum(['roles'])).optional(),
      limit: s.integer().min(1).max(50).default(10),
    }),
    responses: { 200: User, 404: Problem },
  },
  async (_ctx, { params, query }) => {
    if (params.id === '00000000-0000-0000-0000-000000000000')
      return problem(404, { detail: `No user ${params.id}` })
    const roles = query.expand ? ['viewer'] : []
    return json({ id: params.id, name: 'Ada', roles, limit: query.limit })
  },
)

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
