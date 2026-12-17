import { formatCents } from '../lib/money.ts'

/** The web service's home page. */
export const head = { title: 'Services' }

export default function Home() {
  return (
    <main>
      <h1>Services</h1>
      <p>
        One repository, three services: web, billing and search. A sample price:{' '}
        {formatCents(1250, 'EUR')}.
      </p>
    </main>
  )
}
