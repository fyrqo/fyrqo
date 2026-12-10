import type { LayoutProps, RequestContext } from 'fyrqo'

export const loader = (ctx: RequestContext<'/'>) => ({ user: ctx.url.hostname })

export default function Layout(props: LayoutProps<'/'>) {
  const user: string = props.data.user
  return (
    <main data-user={user}>
      {props.children}
    </main>
  )
}
