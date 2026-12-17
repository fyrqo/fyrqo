import { Broken } from '../../../components/Broken.tsx'

export const head = { title: 'Broken island' }

export default function BrokenIsland() {
  return (
    <>
      <h1>Broken island</h1>
      <Broken client:load />
    </>
  )
}
