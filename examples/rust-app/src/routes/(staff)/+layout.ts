import type { RequestContext, Rules } from 'fyrqo/server'

/** The staff's routes, whatever their URL: a group adds nothing to it. */
export const guard = (ctx: RequestContext) => ctx.request.headers.get('x-member') === 'staff'
export const rules = { headers: { 'x-section': 'staff' } } satisfies Rules
