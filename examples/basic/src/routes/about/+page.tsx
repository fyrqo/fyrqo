import type { HeadData } from 'fyrqo'

export const head: HeadData = { title: 'About · Fyrqo' }

/** Rendered once at build time, then served as a file. */
export const prerender = true

export function loader() {
  return { builtAt: new Date().toISOString() }
}

export default function About(props: { data: ReturnType<typeof loader> }) {
  return (
    <>
      <h1>About</h1>
      <p class="built-at">Built at {props.data.builtAt}</p>
    </>
  )
}
