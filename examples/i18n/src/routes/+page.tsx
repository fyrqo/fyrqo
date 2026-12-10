import type { HeadData, PageProps } from 'fyrqo'
import { Counter } from '../components/Counter.tsx'

export const head: HeadData = {
  title: 'Simple pricing',
  description: 'Plans for teams of every size.',
}

export const prerender = true

export function loader() {
  return { seats: 5 }
}

export default function Home(props: PageProps<'/'>) {
  return (
    <>
      <h1>Simple pricing</h1>
      <p>
        Start free, upgrade when your team grows to <strong>{props.data.seats} seats</strong>.
      </p>
      <img src="/fjord.svg" alt="A quiet fjord at dawn" width="320" height="80" />
      <Counter start={1} client:load />
      <p>
        Read <a href="/about">more about us</a>, or run <code>bun create fyrqo</code> to start.
      </p>
    </>
  )
}
