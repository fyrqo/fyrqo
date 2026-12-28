import { For } from 'fyrqo'

interface Row {
  id: number
  name: string
  price: number
}

export const head = { title: 'Rows' }

/** Makes the list as docs/guide/rust-backend.md says: with `push()` or `Array.from()` it would stay JavaScript there. */
export const loader = () => ({
  rows: [...'.'.repeat(50)].map((_, i) => ({ id: i, name: `row ${i}`, price: i * 0.5 })),
})

/** A page that is rendered for each request, with a list of 50 rows. */
export default function Rows({ data }: { data: { rows: Row[] } }) {
  return (
    <main>
      <h1>Rows</h1>
      <ul>
        <For each={data.rows}>
          {(row) => (
            <li id={`r${row.id}`}>
              <b>{row.name}</b> <span>{row.price}</span>
            </li>
          )}
        </For>
      </ul>
    </main>
  )
}
