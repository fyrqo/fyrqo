import { For } from 'fyrqo'
import { posts } from '../lib/posts.ts'

export const head = {
  title: 'Fyrqo blog',
  description: 'A statically generated blog built with Fyrqo.',
}

export const loader = () => ({ posts })

export default function Index(props: { data: ReturnType<typeof loader> }) {
  return (
    <>
      <h1>Blog</h1>
      <ul>
        <For each={props.data.posts}>
          {(post) => (
            <li>
              <a href={`/blog/${post.slug}`}>{post.title}</a>{' '}
              <time datetime={post.date}>{post.date}</time>
            </li>
          )}
        </For>
      </ul>
    </>
  )
}
