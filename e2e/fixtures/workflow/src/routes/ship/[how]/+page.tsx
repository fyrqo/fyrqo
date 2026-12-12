import type { PageProps, RequestContext } from 'fyrqo'

/** Answers with where the form was sent, how, and the fields named like a form's own properties. */
export async function action(ctx: RequestContext) {
  const form = await ctx.request.formData()
  const type = ctx.request.headers.get('content-type') ?? ''
  return {
    received: {
      how: ctx.params.how,
      multipart: type.startsWith('multipart/form-data'),
      action: form.get('action'),
      method: form.get('method'),
      target: form.get('target'),
      enctype: form.get('enctype'),
      id: form.get('id'),
      order: form.get('order'),
    },
  }
}

/**
 * A form whose fields are named `id`, `action`, `method`, `target` and `enctype`: in the DOM, `form.action` and
 * the others are those fields, not the form's own attributes. Its second button sends it elsewhere (`formaction`).
 */
export default function Ship(props: PageProps & { form?: { received: unknown } }) {
  return (
    <>
      <h1>Ship</h1>
      <form action="/ship/standard" method="post" enctype="multipart/form-data">
        <input type="hidden" name="id" value="shipping" />
        <input type="hidden" name="action" value="preview" />
        <input type="hidden" name="method" value="get" />
        <input type="hidden" name="target" value="_self" />
        <input type="hidden" name="enctype" value="text/plain" />
        <input name="order" aria-label="Order" value="17" />
        <button type="submit" id="standard">
          Ship
        </button>
        <button type="submit" id="express" formaction="/ship/express">
          Express
        </button>
      </form>
      {props.form ? <pre id="received">{JSON.stringify(props.form.received)}</pre> : null}
    </>
  )
}
