import { type RequestContext, redirect } from 'fyrqo/server'

export async function action(ctx: RequestContext) {
  const form = await ctx.request.formData()
  ctx.session.regenerate()
  ctx.session.set('user', String(form.get('user')))
  return redirect('/')
}

export default () => (
  <form method="post">
    <h1>Sign in</h1>
    <input name="user" aria-label="Name" />
    <button type="submit">Sign in</button>
  </form>
)
