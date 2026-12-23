import { Await, type PageProps } from 'fyrqo'
import { defer, sleep } from 'fyrqo/server'

export const head = { title: 'invoices' }

export function loader() {
  return { rows: defer(sleep(120, 'all invoices of Ada')) }
}

/** Nothing of it is there when the page starts: the server sends `+loading` first, the same for each such page. */
export default function Page(props: PageProps<ReturnType<typeof loader>>) {
  return (
    <>
      <h1>Your invoices</h1>
      <Await value={props.data.rows}>{(rows) => <p class="rows">{rows}</p>}</Await>
    </>
  )
}
