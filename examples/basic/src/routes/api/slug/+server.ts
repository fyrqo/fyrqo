import { slugify, stats } from 'rust:basic_server'
import { json, type RequestContext } from 'fyrqo/server'

/** A Rust crate called from TS: the addon in dev and on Bun/Node/Deno, linked in the Rust build. */
export async function GET(ctx: RequestContext) {
  const title = ctx.url.searchParams.get('title') ?? ''
  return json({ slug: await slugify(title), stats: await stats(title) })
}
