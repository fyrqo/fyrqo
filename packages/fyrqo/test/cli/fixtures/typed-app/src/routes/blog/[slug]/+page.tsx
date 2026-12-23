import type { PageProps, RequestContext } from 'fyrqo'
import { s } from 'fyrqo/openapi'
import { notFound, redirect } from 'fyrqo/server'

export const search = s.object({
  page: s.integer().min(1).default(1),
  q: s.string().optional(),
})

export interface Post {
  slug: string
  title: string
}

export async function loader(ctx: RequestContext<'/blog/[slug]'>) {
  if (ctx.params.slug === 'gone') return notFound()
  if (ctx.params.slug === 'moved') return redirect('/')
  const post: Post = { slug: ctx.params.slug, title: ctx.search.q ?? '' }
  return { post, page: ctx.search.page }
}

export async function action(ctx: RequestContext<'/blog/[slug]'>) {
  if (ctx.params.slug === 'x') return redirect('/')
  return { saved: true as const }
}

export default function PostPage(props: PageProps<'/blog/[slug]'>) {
  return (
    <article>
      <h1>{props.data.post.title}</h1>
      <p>{props.search.page}</p>
    </article>
  )
}
