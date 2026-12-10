import type { LayoutProps } from 'fyrqo'

export default function Layout(props: LayoutProps<'/'>) {
  return (
    <>
      <header>
        <nav>
          <a class="brand" href="/">
            fyrqo
          </a>
          <a href="/">Home</a>
          <a href="/counter">Counter</a>
        </nav>
      </header>
      <main>{props.children}</main>
    </>
  )
}
