import { json, type RequestContext } from 'fyrqo/server'

/** GET /api/words: a header and a cookie as the handler reads them, and a header of its own, all with letters outside ASCII. */
export function GET(ctx: RequestContext) {
  ctx.setHeader('content-disposition', 'attachment; filename="café.pdf"')
  return json({
    header: ctx.request.headers.get('x-city'),
    cookie: ctx.cookies.get('city') ?? null,
  })
}
