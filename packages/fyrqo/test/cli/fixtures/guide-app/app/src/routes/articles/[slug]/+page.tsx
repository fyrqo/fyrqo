import type { PageProps, RequestContext } from 'fyrqo'
import { notFound } from 'fyrqo/server'
import { getPost } from '../../../lib/posts.ts'

export async function loader({ params }: RequestContext<'/articles/[slug]'>) {
  const post = await getPost(params.slug)
  if (!post) throw notFound()
  return post
}

export default function Article({ data }: PageProps<'/articles/[slug]'>) {
  return <h1>{data.title}</h1>
}
