import { Await, type PageProps, type RequestContext, Suspense } from 'fyrqo'
import { defer, sleep } from 'fyrqo/server'
import { Panel } from '../../../components/Panel.tsx'

export const head = { title: 'Price' }

export function loader(ctx: RequestContext) {
  const id = ctx.params.id ?? ''
  return { id, price: defer(sleep(120, `price of ${id}`)) }
}

/** What the server sends first is the same for every product: the price comes later. */
export default function Price(props: PageProps<ReturnType<typeof loader>>) {
  return (
    <>
      <h1>Product {props.data.id}</h1>
      <Panel client:load title="Price">
        <Suspense fallback={<p class="price">loading…</p>}>
          <Await value={props.data.price}>{(price) => <p class="price">{price}</p>}</Await>
        </Suspense>
      </Panel>
    </>
  )
}
