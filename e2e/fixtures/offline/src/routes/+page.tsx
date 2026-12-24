import type { PageProps } from 'fyrqo'
import type { RequestContext } from 'fyrqo/server'

export const loader = (ctx: RequestContext) => ({ user: String(ctx.session.get('user') ?? '') })

export default ({ data }: PageProps<'/'>) => (
  <main>
    <h1>{data.user ? `Hello ${data.user}` : 'Welcome'}</h1>
    <a href="/account">Account</a> <a href="/news">News</a> <a href="/logout">Sign out</a>
  </main>
)
