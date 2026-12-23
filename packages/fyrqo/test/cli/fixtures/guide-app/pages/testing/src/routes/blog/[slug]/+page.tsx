import type { PageProps } from 'fyrqo'
import { notFound, type RequestContext } from 'fyrqo/server'

const posts = new Map([['hello', { title: 'Hello' }]])

export async function loader(ctx: RequestContext<{ slug: string }>) {
  const post = posts.get(ctx.params.slug)
  if (!post) throw notFound()
  ctx.setHeader('cache-control', 'max-age=60')
  return post
}

export default function PostPage({ data }: PageProps<'/blog/[slug]'>) {
  return <h1>{data.title}</h1>
}
