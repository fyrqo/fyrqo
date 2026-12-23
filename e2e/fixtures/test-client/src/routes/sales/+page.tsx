import { Filter } from '../../components/Filter'

const rows = [
  { name: 'A & "B" <c>', total: 1.5 },
  { name: 'D', total: 2 },
]

/** Elements that take data. */
export default function Sales() {
  const sizes = { page: 10 }
  return (
    <main>
      <shop-chart rows={rows} page-sizes={[10, 20]} total={rows.length} busy={false} />
      {rows.map((row) => (
        <shop-total row={row} {...{ sizes }} />
      ))}
      <Filter client:load />
    </main>
  )
}
