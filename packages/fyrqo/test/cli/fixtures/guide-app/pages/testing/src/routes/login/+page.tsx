import type { PageProps } from 'fyrqo'
import { type RequestContext, redirect } from 'fyrqo/server'

export async function action(ctx: RequestContext<'/login'>) {
  const form = await ctx.request.formData()
  if (form.get('user') !== 'ada' || form.get('password') !== 'correct horse')
    return { error: 'Wrong name or password' }
  await ctx.session.regenerate()
  ctx.session.set('userId', 'ada')
  return redirect('/', 303)
}

export default function Login({ form }: PageProps<'/login'>) {
  return (
    <form method="post">
      <input name="user" aria-label="Name" />
      <input name="password" type="password" aria-label="Password" />
      <button type="submit">Sign in</button>
      <p role="alert">{form?.error}</p>
    </form>
  )
}
