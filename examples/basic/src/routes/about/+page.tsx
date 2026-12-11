import type { HeadData } from 'fyrqo'

export const head: HeadData = { title: 'About · Fyrqo' }

/** Rendered once at build time, then served as a file. */
export const prerender = true

export function loader() {
  return { builtAt: new Date().toISOString(), stage: process.env.NODE_ENV }
}

export default function About(props: { data: ReturnType<typeof loader> }) {
  return (
    <>
      <h1>About</h1>
      <p class="built-at">Built at {props.data.builtAt}</p>
      {/* The build's own two flags, in a loader and in a component: the same on both runtimes. */}
      <p class="stage">
        {import.meta.env.DEV ? 'Served by fyrqo dev' : 'A build'} for {props.data.stage}
      </p>
    </>
  )
}
