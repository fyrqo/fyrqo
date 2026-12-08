export interface Post {
  slug: string
  title: string
  date: string
  body: string[]
}

export const posts: Post[] = [
  {
    slug: 'zero-js',
    title: 'Zero JavaScript by default',
    date: '2026-12-01',
    body: [
      'Pages are HTML first.',
      'Interactivity is added per component, only where it is needed.',
    ],
  },
  {
    slug: 'instant-navigation',
    title: 'Instant navigation without a client router',
    date: '2026-12-05',
    body: [
      'Speculation Rules prerender the next page on hover.',
      'View Transitions animate between documents.',
    ],
  },
]

export const findPost = (slug: string): Post | undefined => posts.find((p) => p.slug === slug)
