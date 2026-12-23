export interface Post {
  slug: string
  title: string
  excerpt: string
  html: string
}

export const posts: Post[] = [
  { slug: 'hello', title: 'Hello', excerpt: 'The first post.', html: '<p>Hello.</p>' },
  { slug: 'islands', title: 'Islands', excerpt: 'What ships.', html: '<p>Islands.</p>' },
]

export async function getPost(slug: string): Promise<Post | undefined> {
  return posts.find((post) => post.slug === slug)
}
