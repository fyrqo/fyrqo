import type { PageProps, RequestContext } from 'fyrqo'
import { sleep } from 'fyrqo/server'
import { Again } from '../../components/Again.tsx'

export const head = { title: 'Order' }

/** An order that is sent again after it got no answer is placed once. */
export const idempotent = {}

export async function action(ctx: RequestContext) {
  const form = await ctx.request.formData()
  const number = ((await ctx.kv.get<number>('orders')) ?? 0) + 1
  await ctx.kv.set('orders', number)
  // A payment takes a while.
  await sleep(Number(form.get('takes')))
  const file = form.get('file')
  return { number, bytes: file !== null && typeof file !== 'string' ? file.size : 0 }
}

function Fields() {
  return (
    <>
      <input name="item" aria-label="Item" />
      <input name="takes" aria-label="Milliseconds the payment takes" value="0" />
    </>
  )
}

export default function Order(props: PageProps & { form?: { number: number; bytes: number } }) {
  return (
    <>
      <h1>Order</h1>
      {props.form ? (
        <p id="placed">
          Order {props.form.number}, {props.form.bytes} bytes
        </p>
      ) : null}
      <Again client:load />
      <form method="post" id="plain">
        <Fields />
        <button type="submit">Order</button>
      </form>
      <form method="post" enctype="multipart/form-data" id="files">
        <Fields />
        <input type="file" name="file" aria-label="Drawing" />
        <button type="submit">Order from a drawing</button>
      </form>
    </>
  )
}
