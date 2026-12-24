import { error, json, notFound, type RequestContext, redirect } from 'fyrqo/server'

/** A hook that answers in the handler's place: an `error()` or a `redirect()` it returns never means "go on". */
function gate(ctx: RequestContext) {
  const hook = ctx.url.searchParams.get('hook')
  if (hook === 'error') return error(403, 'Members only')
  return hook === 'redirect' ? redirect('/', 303) : undefined
}

export const before = [gate]

/** GET /api/returned: `error()` and `notFound()` answer an endpoint as they do thrown. */
export function GET(ctx: RequestContext) {
  const id = ctx.url.searchParams.get('id')
  try {
    if (!id) return error(400, 'Which one?')
  } catch {
    return json({ caught: true })
  }
  // An address the app writes itself is escaped as `redirect()` escapes it.
  if (id === 'moved') return new Response(null, { status: 303, headers: { location: '/café?é=ü' } })
  return id === '1' ? json({ id }) : notFound('No such item')
}
