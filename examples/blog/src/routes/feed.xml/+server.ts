import { posts } from '../../lib/posts.ts'

export const GET = (): Response => {
  const items = posts
    .map((p) => `<item><title>${p.title}</title><link>/blog/${p.slug}</link></item>`)
    .join('')
  return new Response(
    `<?xml version="1.0"?><rss version="2.0"><channel><title>Fyrqo blog</title>${items}</channel></rss>`,
    {
      headers: { 'content-type': 'application/rss+xml' },
    },
  )
}
