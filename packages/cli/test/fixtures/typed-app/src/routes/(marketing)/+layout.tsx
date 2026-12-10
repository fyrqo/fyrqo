import type { LayoutProps } from 'fyrqo'

export default function Marketing(props: LayoutProps<'/(marketing)'>) {
  const data: undefined = props.data
  return <div data-x={String(data)}>{props.children}</div>
}
