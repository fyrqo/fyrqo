import type { HeadData } from 'fyrqo'

export const head: HeadData = { title: 'Fyrqo on Cloudflare' }

export default function Home() {
  return (
    <main>
      <h1>Fyrqo on Cloudflare</h1>
      <p>KV, D1, R2, queues, crons and Durable Objects, from the TS and the Rust runtime.</p>
    </main>
  )
}
