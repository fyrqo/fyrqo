import type { LayoutProps } from 'fyrqo'

export default function Layout(props: LayoutProps) {
  return (
    <>
      <header>
        <nav>
          <a href="/">Home</a>
        </nav>
        {/* Shared by every page: what a visitor typed or chose here is not a record's. */}
        <form action="/search">
          <input name="q" aria-label="Search" />
        </form>
        <select id="units" aria-label="Units">
          <option>metric</option>
          <option>imperial</option>
        </select>
        <details class="filters">
          <summary>Filters</summary>
          <p>Only open invoices</p>
        </details>
      </header>
      <main>{props.children}</main>
      {/* Sent open on every page, in the flow of the page so it covers nothing. */}
      <dialog class="notice" open style="position: static">
        <form method="dialog">
          <button type="submit">Got it</button>
        </form>
      </dialog>
    </>
  )
}
