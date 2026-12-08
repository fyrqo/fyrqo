import { greet, stats } from 'rust:rust_app_server'
import { json, type RequestContext } from 'fyrqo/server'

/** GET /api/hello?name=Ada: TS in dev, compiled to Rust by `fyrqo build`. */
export async function GET(ctx: RequestContext) {
  const name = ctx.url.searchParams.get('name') ?? ''
  return json({ message: await greet(name), stats: await stats(name) })
}
