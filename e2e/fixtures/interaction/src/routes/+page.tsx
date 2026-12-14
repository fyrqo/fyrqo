import { Filter } from '../components/Filter.tsx'
import { Rows } from '../components/Rows.tsx'

export const head = { title: 'Interaction' }

export default function InteractionPage() {
  return (
    <>
      <h1>Interaction</h1>
      <a href="/other" id="to-other">
        Other
      </a>
      <Filter client:load />
      <Rows client:load />
    </>
  )
}
