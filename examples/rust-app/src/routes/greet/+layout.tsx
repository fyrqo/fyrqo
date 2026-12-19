import type { LayoutProps } from 'fyrqo'
import './layout.css'

export default function Layout(props: LayoutProps<'/greet'>) {
  return <section class="greetings">{props.children}</section>
}
