export interface Post {
  slug: string
  title: string
  date: string
  body: string[]
  /** A picture under `public/`, by path. */
  image: string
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
    image: '/photos/harbour.png',
  },
  {
    slug: 'instant-navigation',
    title: 'Instant navigation without a client router',
    date: '2026-12-05',
    body: [
      'Speculation Rules prerender the next page on hover.',
      'View Transitions animate between documents.',
    ],
    image: '/photos/harbour.png',
  },
]

export const findPost = (slug: string): Post | undefined => posts.find((p) => p.slug === slug)
