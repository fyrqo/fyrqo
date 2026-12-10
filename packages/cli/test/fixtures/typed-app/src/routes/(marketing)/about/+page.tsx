import type { PageProps } from 'fyrqo'

export default function About(props: PageProps<'/about'>) {
  return <p>{props.url.pathname}</p>
}
