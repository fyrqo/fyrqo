import { json, type RequestContext } from 'fyrqo/server'

/** GET /search?q=…: TS in dev, compiled to Rust by `fyrqo build`. `index` is what the service's hook set. */
export async function GET(ctx: RequestContext) {
  const q = ctx.url.searchParams.get('q') ?? ''
  return json({ service: 'search', q, hits: q.length, index: ctx.locals.index })
}
