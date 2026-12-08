import type { HeadData } from 'fyrqo'

export const head: HeadData = {
  title: 'Fyrqo: zero JS by default',
  description: 'A static page rendered on the server. It ships no JavaScript at all.',
}

export default function Home() {
  return (
    <>
      <h1>Hello from Fyrqo</h1>
      <p>
        This page is plain HTML and CSS. View the source: there is no <code>&lt;script&gt;</code>{' '}
        except the speculation rules that make the next navigation instant.
      </p>
      <p>
        <a href="/counter">See an interactive island →</a>
      </p>
    </>
  )
}
