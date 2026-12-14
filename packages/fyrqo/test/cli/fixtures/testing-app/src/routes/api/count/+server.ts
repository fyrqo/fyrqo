import { Problem, route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'

// Answers a string where its schema says number: response validation catches it in dev and tests.
export const GET = route({ responses: { 200: s.object({ n: s.number() }), 404: Problem } }, () =>
  json({ n: 'one' }),
)
