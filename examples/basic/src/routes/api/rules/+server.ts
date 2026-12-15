import { route, s } from 'fyrqo/openapi'
import { json, type RequestContext } from 'fyrqo/server'

/**
 * Route rules (RFC 0019 §7) over the config's `rules['/api/rules/**']`: this route's `cache` wins over the path's,
 * its headers merge with the path's by name, and `null` turns the path's `X-Robots-Tag` off. `bun run e2e:rust`
 * compares both runtimes.
 */
export const rules = {
  cache: { public: true, maxAge: 30 },
  headers: { 'X-Rules': 'route', 'X-Robots-Tag': null },
}

/** GET /api/rules: the route's rules; the header the handler sets wins over them. */
export function GET(_ctx: RequestContext) {
  return json({ ok: true }, { headers: { 'x-own': 'handler' } })
}

/** POST /api/rules: a body over the method's 16 bytes is a 413, its rate limit counts under the method. */
export const POST = route(
  {
    body: s.object({ note: s.string() }),
    rules: { bodyLimit: 16, rateLimit: { limit: 2, window: 60 }, cache: null },
  },
  async (_ctx, { body }) => json({ note: body.note }),
)
