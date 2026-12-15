import { route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'

/** Version 2: public. `Api-Version: 2` reaches it at `/api/greeting` too. */
export const GET = route(
  {
    summary: 'A greeting (version 2)',
    tags: ['greeting'],
    security: [],
    query: s.object({ name: s.string().default('world') }),
    responses: { 200: s.object({ version: s.integer(), text: s.string() }) },
  },
  async (_ctx, { query }) => json({ version: 2, text: `Hello, ${query.name}` }),
)
