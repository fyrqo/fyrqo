import type { HeadData } from 'fyrqo'
import { Counter } from '../../components/Counter.tsx'

export const head: HeadData = {
  title: 'Counter island · Fyrqo',
  description: 'Only the counter downloads JavaScript, and only when it scrolls into view.',
}

export default function CounterPage() {
  return (
    <>
      <h1>Counter island</h1>
      <p>The text around it stays static HTML. Only the counter below is hydrated.</p>
      <Counter start={3}>
        <small>The server supplies this note.</small>
      </Counter>
    </>
  )
}
