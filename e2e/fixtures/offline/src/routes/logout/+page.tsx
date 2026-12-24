import { type RequestContext, redirect } from 'fyrqo/server'

export async function action(ctx: RequestContext) {
  ctx.session.destroy()
  return redirect('/news')
}

export default () => (
  <main>
    <h1>Sign out</h1>
    <form method="post">
      <button type="submit" id="router">
        Sign out
      </button>
    </form>
    <form method="post" data-reload>
      <button type="submit" id="document">
        Sign out
      </button>
    </form>
  </main>
)
