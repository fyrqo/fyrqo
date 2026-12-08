import type { HeadData } from 'fyrqo'

export const head: HeadData = { title: 'News · Fyrqo' }

/** Served from the cache, regenerated in the background at most once a second. */
export const revalidate = 1

let edition = 0

export function loader() {
  edition++
  return { edition, renderedAt: new Date().toISOString() }
}

export default function News(props: { data: ReturnType<typeof loader> }) {
  return (
    <>
      <h1>News</h1>
      <p class="edition">Edition {props.data.edition}</p>
      <p>Rendered at {props.data.renderedAt}</p>
    </>
  )
}
