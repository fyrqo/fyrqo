import type { RequestContext } from 'fyrqo'

export interface User {
  id: string
  name: string
}

/** Adds nothing: its result types nothing. */
function requestTag(ctx: RequestContext) {
  ctx.setHeader('x-tag', '1')
}

/** `{ locals: { user } }` types `ctx.locals.user` everywhere. */
async function session(ctx: RequestContext) {
  if (ctx.url.searchParams.has('refuse')) return new Response(null, { status: 401 })
  const user: User = { id: ctx.url.hostname, name: 'Ada' }
  return { locals: { user } }
}

// `as const`: `requestTag` returns nothing, and in a plain array its type would absorb `session`'s.
export const before = [requestTag, session] as const
