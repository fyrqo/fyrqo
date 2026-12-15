import { route } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'

/**
 * A route whose `security` is only documented (`api.securityCheck` is `'document'` by default): a request
 * without the token gets in, on both runtimes, and checking it is the app's.
 */
export const GET = route({ security: ['bearer'] }, async (ctx) =>
  json({ token: ctx.request.headers.get('authorization') !== null }),
)
