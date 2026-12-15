import type { RequestContext } from 'fyrqo/server'
import { useStore } from 'fyrqo/store'
import { cartStore } from './stores/cart.ts'

/**
 * Runs before every route, after its guards: `locals` it returns are the request's. The cart is the request's own
 * (`scope: 'request'`): its loader and its islands see the note.
 */
async function tagApp(_ctx: RequestContext) {
  const cart = useStore(cartStore)
  cart.note.value = 'tagged by a hook'
  return { locals: { app: 'rust-app' } }
}

/** Runs on every response, pages and error pages included, after the route's and the layouts' own `after`. */
async function stampApp({ response }: { ctx: RequestContext; response: Response }) {
  response.headers.set('x-hooks', 'rust-app')
}

export const before = [tagApp]
export const after = [stampApp]
