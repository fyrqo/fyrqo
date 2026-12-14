import type { PageProps, RequestContext } from 'fyrqo'
import { For } from 'fyrqo'
import { date } from 'fyrqo/fmt'
import { Image } from 'fyrqo/image'
import { error } from 'fyrqo/server'
import { findPost, type Post, posts } from '../../../lib/posts.ts'

export const prerender = { entries: () => posts.map((p) => ({ slug: p.slug })) }

export const loader = ({ params }: RequestContext) => {
  const post = findPost(params.slug ?? '')
  if (!post) throw error(404, 'Post not found')
  return post
}

export const head = ({ data }: { data: Post }) => ({ title: data.title, description: data.body[0] })

export default function PostPage(props: PageProps<Post>) {
  const post = props.data
  return (
    <article>
      <h1>{post.title}</h1>
      <time datetime={post.date}>{date(post.date, 'D MMMM YYYY')}</time>
      <For each={post.body}>{(paragraph) => <p>{paragraph}</p>}</For>
      {/* A path, as a CMS would give it: `images.public` lists the file, so it is encoded too. */}
      <Image src={post.image} alt="The harbour" width={320} />
    </article>
  )
}
