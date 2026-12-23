import type { LayoutProps, RequestContext } from 'fyrqo'
import { error } from 'fyrqo/server'

/** Of the members, only for the owner: the others get the team's error page, not this folder's. */
export async function guard(ctx: RequestContext) {
  if (ctx.url.searchParams.get('role') !== 'owner') throw error(403, 'For the owner')
}

export async function loader() {
  return { due: 42 }
}

export default function Billing(props: LayoutProps<'/errors/teams/[team]/billing'>) {
  return (
    <section class="billing">
      <p>Due: {props.data.due}</p>
      {props.children}
    </section>
  )
}
