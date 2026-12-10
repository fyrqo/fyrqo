import type { HeadData } from 'fyrqo'

export const head: HeadData = { title: 'About us' }

export default function About() {
  return (
    <>
      <h1>About us</h1>
      {/* @i18n-note: "Fyrqo" is the product name. */}
      <p>
        We build <span translate="no">Fyrqo</span> in the open.
      </p>
      {/* @i18n-context: navigation */}
      <a href="/">Home</a>
      <form method="post" action="/about">
        <input type="submit" value="Send" />
      </form>
    </>
  )
}

export function action() {
  return { sent: true }
}
