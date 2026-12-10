import type { PageProps } from 'fyrqo'

export default function Pricing(props: PageProps<'/[[lang]]/pricing'>) {
  return <p>{props.params.lang ?? 'en'}</p>
}
