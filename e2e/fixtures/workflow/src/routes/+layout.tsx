import type { LayoutProps } from 'fyrqo'

export default function Layout(props: LayoutProps) {
  return (
    <>
      <header>
        <nav>
          <a href="/">Home</a>
        </nav>
      </header>
      <main>{props.children}</main>
    </>
  )
}
