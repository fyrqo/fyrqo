import { route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'

/**
 * Route rules and the API contract together (RFC 0019): GET is kept a minute by URL, so `Api-Version: 1` at
 * /api/drafts, which picks this endpoint by header, is answered afresh each time; POST needs a bearer token, and its
 * 401 comes before its body limit's 413. `bun run e2e:rust` compares both runtimes.
 */
export const rules = { revalidate: 60 }

let drafts = 0

/** GET /api/v1/drafts: the count of answers made, which a cached copy does not raise. */
export function GET() {
  drafts++
  return json({ drafts })
}

/**
 * POST /api/v1/drafts: a bearer token, and a body of at most 32 bytes. Fyrqo checks that a token is there. An app
 * verifies it too, in a `before` hook of the folder's `+layout.ts`.
 */
export const POST = route(
  {
    security: ['bearer'],
    body: s.object({ text: s.string() }),
    rules: { bodyLimit: 32 },
  },
  async (_ctx, { body }) => json({ text: body.text }, { status: 201 }),
)
