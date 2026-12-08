import { Broken } from '../../../components/Broken.tsx'

export default function BrokenIsland() {
  return (
    <>
      <h1>Broken island</h1>
      <Broken client:load />
    </>
  )
}
