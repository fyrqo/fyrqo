import type { RequestContext } from 'fyrqo'
import { json } from 'fyrqo/server'

/** Endpoints get `ctx.locale` too; their URLs are never localized. */
export function GET(ctx: RequestContext<'/api/hello'>) {
  return json({ locale: ctx.locale })
}
