import type { LayoutProps } from 'fyrqo'

/** A layout's hook: its locals are typed for every route below it, and no other. */
const campaign = () => ({ locals: { campaign: 'spring' } })

export const before = [campaign]

export default function Marketing(props: LayoutProps<'/(marketing)'>) {
  const data: undefined = props.data
  return <div data-x={String(data)}>{props.children}</div>
}
