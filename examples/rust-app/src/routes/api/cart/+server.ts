import { json, type RequestContext } from 'fyrqo/server'
import { useStore } from 'fyrqo/store'
import { cartStore } from '../../../stores/cart.ts'

/** The request's cart from an endpoint: what the hook wrote, then `?add=`. */
export function GET(ctx: RequestContext) {
  const cart = useStore(cartStore)
  const add = ctx.url.searchParams.get('add')
  if (add) cart.add(add)
  return json({ id: cart.$id, count: cart.count.value, state: cart.$snapshot() })
}
