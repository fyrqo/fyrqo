import type { HeadData } from 'fyrqo'

export const head: HeadData = {
  title: 'Greetings',
  description: 'Try a greeting rendered by Rust.',
}

export default function Greetings() {
  return (
    <>
      <h1>Greetings</h1>
      <a href="/greet/Ada">Greet Ada</a>
    </>
  )
}
