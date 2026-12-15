import { json, type RequestContext, type Rules } from 'fyrqo/server'

// A rule key of an installed plugin is typed.
export const rules: Rules = { tenant: { required: true } }
export const off: Rules = { tenant: null }
// @ts-expect-error `required` is a boolean
export const wrong: Rules = { tenant: { required: 'yes' } }
// @ts-expect-error `audit` is not installed, so it has no rule key
export const unknown: Rules = { audit: {} }

export function GET(ctx: RequestContext) {
  // An installed plugin's `ctx` key is typed.
  const tenant: string = ctx.tenant
  // @ts-expect-error `audit` is not in `plugins`: `ctx.auditor` does not exist
  ctx.auditor
  return json({ tenant })
}
