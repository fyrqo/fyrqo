import { Filter } from '../../components/Filter'

const rows = [
  { name: 'A & "B" <c>', total: 1.5 },
  { name: 'D', total: 2 },
]

/** Values that JSON has no text for, and keys that JavaScript reads in the order of their numbers. */
const odd = { name: 'odd', none: undefined, 10: 'ten', 2: [undefined, 0 / 0, -0, 1e21, null] }

/** Elements that take data. */
export default function Sales() {
  const sizes = { page: 10 }
  return (
    <main>
      <shop-odd kinds={odd} data-list={[1]} />
      <shop-chart rows={rows} page-sizes={[10, 20]} total={rows.length} busy={false} />
      {rows.map((row) => (
        <shop-total row={row} {...{ sizes }} />
      ))}
      <Filter client:load />
    </main>
  )
}
