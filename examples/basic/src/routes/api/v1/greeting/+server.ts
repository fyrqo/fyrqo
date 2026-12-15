import { route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'

/**
 * Version 1: needs a bearer token or an API key (a 401 with both challenges without one), and is on its way out:
 * `Deprecation` and `Sunset` on every answer. `Api-Version: 1` reaches it at `/api/greeting` too.
 */
export const GET = route(
  {
    summary: 'A greeting (version 1)',
    tags: ['greeting'],
    security: ['bearer', 'apiKey'],
    deprecated: '2026-12-01',
    sunset: '2027-06-30',
    responses: { 200: s.object({ version: s.integer(), text: s.string() }) },
  },
  async () => json({ version: 1, text: 'Hello' }),
)
