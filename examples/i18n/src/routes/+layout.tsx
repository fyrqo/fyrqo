import type { LayoutProps } from 'fyrqo'
import { LanguagePicker } from '../components/LanguagePicker.tsx'
import { TextSize } from '../components/TextSize.tsx'

export default function Layout(props: LayoutProps<'/'>) {
  return (
    <>
      <header>
        <nav>
          <a href="/">Home</a>
          <a href="/about">About us</a>
          <LanguagePicker client:load />
          <TextSize client:load />
        </nav>
        {/* Without JavaScript: plain links to each language. */}
        <noscript>
          <a href="/" hreflang="en" translate="no">
            English
          </a>{' '}
          <a href="/" hreflang="es" translate="no">
            Español
          </a>{' '}
          <a href="/" hreflang="ar" translate="no">
            العربية
          </a>
        </noscript>
      </header>
      <main>{props.children}</main>
    </>
  )
}
