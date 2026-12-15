import { contract, Problem, s } from 'fyrqo/openapi'

export const User = s
  .object({
    id: s.string().uuid(),
    name: s.string(),
    roles: s.array(s.enum(['admin', 'editor', 'viewer'])),
  })
  .named('User')

/** Contract first: the server implements it, and the client calls it with `api.call(getUser, …)`. */
export const getUser = contract({
  method: 'GET',
  path: '/api/users/[id]',
  summary: 'Get a user',
  tags: ['users'],
  params: s.object({ id: s.string().uuid().describe('The user id') }),
  query: s.object({
    expand: s.array(s.enum(['roles'])).optional(),
    limit: s.integer().min(1).max(50).default(10),
  }),
  responses: { 200: User, 404: Problem },
})

/**
 * A form's contract: the signup page's `action` implements it, so its fields are validated on both runtimes and
 * `form.values` and `form.errors` are typed in the page.
 */
export const signup = contract({
  method: 'POST',
  path: '/signup',
  body: s.object({
    name: s.string().min(1).max(40),
    email: s.string().email(),
    age: s.integer().min(18),
  }),
})
