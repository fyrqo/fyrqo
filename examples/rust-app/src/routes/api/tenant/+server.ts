import { json, type RequestContext } from 'fyrqo/server'

/** A route that needs a tenant: without the header, the plugin answers 400. */
export const rules = { tenant: { required: true } }

/** GET /api/tenant: the tenant the plugin derived. */
export function GET(ctx: RequestContext) {
  return json({ tenant: ctx.tenant })
}
