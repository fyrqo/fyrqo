import type { HeadData } from 'fyrqo'
import { Counter } from '../components/Counter.tsx'

export const head: HeadData = { title: 'My Fyrqo app', description: 'Built with Fyrqo.' }

export default function Home() {
  return (
    <>
      <h1>Welcome to Fyrqo</h1>
      <p>
        Edit <code>src/routes/+page.tsx</code> and save. Everything here is static HTML, except the
        counter island below.
      </p>
      <Counter />
    </>
  )
}
