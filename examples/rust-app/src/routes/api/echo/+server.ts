import { echo } from 'rust:rust_app_server'
import { json, type RequestContext } from 'fyrqo/server'

/** What comes back from the Rust function, or the error of the call. */
async function sent(value: unknown) {
  try {
    return { got: await echo(value) }
  } catch (e) {
    return { name: (e as Error).name, message: (e as Error).message }
  }
}

/** POST /api/echo with a form: what goes to Rust as it is, and what JSON has no form for. */
export async function POST(ctx: RequestContext) {
  const form = await ctx.request.formData()
  const photo = form.get('photo')
  const count = Number(form.get('count'))
  return json([
    await sent(count),
    await sent(1 / count),
    await sent([1, count]),
    await sent({ shelf: { count } }),
    await sent(photo),
    await sent({ at: 1, photo }),
    await sent([[photo]]),
    await sent({ name: form.get('name'), none: undefined, list: [undefined, null, -0, 1.5] }),
    await sent(undefined),
    await sent(ctx.url),
  ])
}
