import type { LayoutProps } from 'fyrqo'

export default function Layout(props: LayoutProps<'/'>) {
  return (
    <main>
      <h1>Welcome back</h1>
      {props.children}
    </main>
  )
}
