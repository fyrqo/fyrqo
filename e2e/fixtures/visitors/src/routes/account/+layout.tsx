import type { LayoutProps } from 'fyrqo'
import { error, type RequestContext } from 'fyrqo/server'

export function guard(ctx: RequestContext) {
  const guest = ctx.session.get('guest')
  if (!guest) throw error(401, 'Sign in first')
}

export default function Account(props: LayoutProps<'/account'>) {
  return <section>{props.children}</section>
}
