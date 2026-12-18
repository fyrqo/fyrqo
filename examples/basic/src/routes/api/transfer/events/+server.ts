import { route, s, stream } from 'fyrqo/openapi'

export const GET = route({ responses: { 200: s.stream(s.object({ count: s.integer() })) } }, () =>
  stream([{ count: 1 }, { count: 2 }]),
)
