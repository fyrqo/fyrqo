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
      </header>
      <main>{props.children}</main>
    </>
  )
}
