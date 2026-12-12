import { Toolbar } from '../../components/Toolbar.tsx'

/** Invoices by filter: the links change only the query, so the toolbar island stays mounted. */
export default function Filters() {
  return (
    <>
      <h1>Invoices</h1>
      <Toolbar />
      <a id="due" href="/filters?filter=due" data-no-prefetch>
        Due
      </a>
      <a id="paid" href="/filters?filter=paid" data-no-prefetch>
        Paid
      </a>
    </>
  )
}
