import type { LayoutProps } from 'fyrqo'

export default function Layout(props: LayoutProps) {
  return (
    <main>
      <p>
        <a href="/">← All posts</a>
      </p>
      {props.children}
    </main>
  )
}
