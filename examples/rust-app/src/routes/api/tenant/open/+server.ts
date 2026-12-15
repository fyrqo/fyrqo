import { json, type RequestContext } from 'fyrqo/server'

/** `null` turns the plugin's hooks off here; its `derive` still runs. */
export const rules = { tenant: null }

/** GET /api/tenant/open: no `x-tenant` header, and no tenant needed. */
export function GET(ctx: RequestContext) {
  return json({ tenant: ctx.tenant })
}
