import { Await, type PageProps, type RequestContext, Suspense } from 'fyrqo'
import { defer, sleep } from 'fyrqo/server'
import { Panel } from '../../components/Panel.tsx'

export const head = { title: 'Cart' }

/** The cart is in a cookie, so either server has it for this visitor alone. */
export function loader(ctx: RequestContext) {
  return { items: defer(sleep(120, ctx.cookies.get('cart') ?? 'nothing')) }
}

export async function action(ctx: RequestContext) {
  const form = await ctx.request.formData()
  const item = String(form.get('item') ?? '')
  ctx.cookies.set('cart', item)
  return { added: item }
}

export default function Cart(
  props: PageProps<ReturnType<typeof loader>> & { form?: { added: string } },
) {
  return (
    <>
      <h1>Cart</h1>
      <Panel client:load title="In your cart">
        <Suspense fallback={<p class="items">loading…</p>}>
          <Await value={props.data.items}>{(items) => <p class="items">{items}</p>}</Await>
        </Suspense>
      </Panel>
      <form method="post">
        <input name="item" aria-label="Item" />
        <button type="submit" id="add">
          Add
        </button>
      </form>
      {props.form ? <p id="added">Added {props.form.added}</p> : null}
    </>
  )
}
