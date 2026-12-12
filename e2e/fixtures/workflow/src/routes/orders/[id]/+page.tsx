import type { PageProps, RequestContext } from 'fyrqo'
import { error } from 'fyrqo/server'

interface Order {
  name: string
  rush: boolean
  gift: boolean
  wrap: boolean
  ship: string
}

/** Order 2 checks every box and the radio without a `value`; order 1 checks none and the one with `value="air"`. */
const ORDERS: Record<string, Order> = {
  '1': { name: 'Ada', rush: false, gift: false, wrap: false, ship: 'air' },
  '2': { name: 'Bea', rush: true, gift: true, wrap: true, ship: 'on' },
}

export function loader(ctx: RequestContext) {
  const id = ctx.params.id ?? ''
  const order = ORDERS[id]
  if (!order) throw error(404, 'No such order')
  return { id, ...order }
}

/**
 * Answers with every field as the server received it: what a database would have been given. Portable, so
 * `e2e/boundary.test.ts` asks the same of the TS and the Rust server.
 */
export async function action(ctx: RequestContext) {
  const form = await ctx.request.formData()
  const file = form.get('attachment')
  return {
    received: {
      order: form.get('order'),
      before: form.get('before'),
      note: form.get('note'),
      contact: form.get('contact'),
      external: form.get('external'),
      rush: form.get('rush'),
      gift: form.get('gift'),
      wrap: form.get('wrap'),
      ship: form.get('ship'),
      after: form.get('after'),
      // An empty file field is a file without a name: `''` on the Rust server, none at all in Bun's FormData.
      attachment: typeof file === 'string' || file === null ? file : (file.name ?? ''),
    },
  }
}

type Data = Order & { id: string }

/**
 * An order form whose fields are not all inside it: a field before it, its record id and a field and a file
 * after it belong to it through `form="order"`. Inside it, a native field, two form-associated custom elements
 * (`x-field`, from `public/x-field.js`: one whose default is the order's, one whose default every order shares),
 * three checkboxes (no `value`, `value=""`, `value="yes"`) and three radios likewise.
 */
export default function OrderPage(props: PageProps<Data> & { form?: { received: unknown } }) {
  const o = props.data
  return (
    <>
      <script type="module" src="/x-field.js" />
      <h1>Order {o.id}</h1>
      <p class="orders">
        <a id="order-1" href="/orders/1" data-no-prefetch>
          Order 1
        </a>
        <a id="order-2" href="/orders/2" data-no-prefetch>
          Order 2
        </a>
      </p>
      <input form="order" name="before" aria-label="Before" />
      <input type="hidden" form="order" name="order" value={o.id} />
      <form id="order" method="post" enctype="multipart/form-data">
        <input name="note" aria-label="Note" />
        <x-field name="contact" label="Contact" value={o.name} />
        <x-field name="external" label="External" value="" />
        <input type="checkbox" name="rush" aria-label="Rush" checked={o.rush} />
        <input type="checkbox" name="gift" aria-label="Gift" value="" checked={o.gift} />
        <input type="checkbox" name="wrap" aria-label="Wrap" value="yes" checked={o.wrap} />
        <input type="radio" name="ship" aria-label="Ship on" checked={o.ship === 'on'} />
        <input type="radio" name="ship" aria-label="Ship empty" value="" checked={o.ship === ''} />
        <input
          type="radio"
          name="ship"
          aria-label="Ship air"
          value="air"
          checked={o.ship === 'air'}
        />
        <button type="submit">Save</button>
      </form>
      <input form="order" name="after" aria-label="After" />
      <input form="order" type="file" name="attachment" aria-label="Attachment" />
      {props.form ? <pre id="received">{JSON.stringify(props.form.received)}</pre> : null}
    </>
  )
}
