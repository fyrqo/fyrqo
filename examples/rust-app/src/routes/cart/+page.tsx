import type { HeadData, PageProps } from 'fyrqo'
import type { RequestContext } from 'fyrqo/server'
import { useStore } from 'fyrqo/store'
import { CartBadge } from '../../components/CartBadge.tsx'
import { cartStore } from '../../stores/cart.ts'
import { visitsStore } from '../../stores/visits.ts'
import './cart.css'

export const head: HeadData = { title: 'Cart' }

/** The loader fills this request's cart (`?add=pen,cup`) and counts the visit; the island renders the same cart. */
export function loader(ctx: RequestContext<'/cart'>) {
  const cart = useStore(cartStore)
  const visits = useStore(visitsStore)
  for (const name of (ctx.url.searchParams.get('add') ?? '').split(',')) if (name) cart.add(name)
  return { count: cart.count.value, views: visits.hit() }
}

export default function Cart({ data }: PageProps<'/cart'>) {
  return (
    <>
      <h1>Cart</h1>
      <p class="cart-count">
        {data.count} items, visit {data.views}.
      </p>
      <CartBadge />
    </>
  )
}
