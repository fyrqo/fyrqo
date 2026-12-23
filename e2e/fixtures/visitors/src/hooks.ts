import type { RequestContext } from 'fyrqo/server'
import { useStore } from 'fyrqo/store'
import { basketStore } from './stores/basket.ts'

/** Before every route: the guest of the cookie, in the request's store and its `locals`. */
async function greet(ctx: RequestContext) {
  const guest = ctx.cookies.get('guest') ?? 'nobody'
  const basket = useStore(basketStore)
  basket.add(guest)
  return { locals: { guest } }
}

export const before = [greet]
