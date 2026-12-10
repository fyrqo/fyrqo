import type { LayoutProps } from 'fyrqo'

export default function Layout(props: LayoutProps<'/'>) {
  return <main>{props.children}</main>
}
