import type { RequestContext } from 'fyrqo'

export async function loader(ctx: RequestContext<{ slug: string }>) {
  await ctx.kv.set('seen', ctx.params.slug)
  ctx.setHeader('x-slug', ctx.params.slug)
  return { slug: ctx.params.slug, seen: await ctx.kv.get('seen') }
}

export default function Home() {
  return <h1>Home</h1>
}
