import type { PageProps } from 'fyrqo'

export const loader = () => 42

export default function Docs(props: PageProps<'/docs/[...path]'>) {
  return <p>{props.params.path}</p>
}
