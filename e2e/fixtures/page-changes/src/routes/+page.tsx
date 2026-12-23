import { Vote } from '../components/Vote.tsx'

export const head = { title: 'Home' }

export default function Home() {
  return (
    <>
      <h1>Home</h1>
      <a href="/votes">Votes</a>
      <Vote client:load />
    </>
  )
}
