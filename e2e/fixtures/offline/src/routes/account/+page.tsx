import type { PageProps } from 'fyrqo'
import { type RequestContext, redirect } from 'fyrqo/server'

/** As the sessions guide prints it. */
export function loader(ctx: RequestContext) {
  const user = ctx.session.get('user')
  if (!user) throw redirect('/login')
  return { user: String(user) }
}

export default ({ data }: PageProps<'/account'>) => (
  <main>
    <h1>Account of {data.user}</h1>
    <a href="/logout">Sign out</a>
  </main>
)
