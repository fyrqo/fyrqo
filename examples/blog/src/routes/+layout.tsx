import type { LayoutProps } from 'fyrqo'
import { Image } from 'fyrqo/image'
import logo from '../images/logo.svg'

export default function Layout(props: LayoutProps) {
  return (
    <main>
      <p>
        <a href="/">
          <Image src={logo} alt="" width={24} /> All posts
        </a>
      </p>
      {props.children}
    </main>
  )
}
