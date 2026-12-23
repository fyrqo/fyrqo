import { json, type RequestContext, type Rules } from 'fyrqo/server'

// Covers the Rust endpoints under /orgs/[org_id] (server/src/lib.rs): by their URL they are in this folder.
type Context = RequestContext<{ orgId: string }>

/** Members of the organization only. A real app reads the user from its session. */
export const guard = (ctx: Context) => ctx.request.headers.get('x-member') === ctx.params.orgId

export const rules = { bodyLimit: 40, headers: { 'x-section': 'orgs' } } satisfies Rules

async function open(ctx: Context) {
  if (ctx.params.orgId === 'closed') return json({ closed: ctx.route.id }, { status: 410 })
}
export const before = [open]
