import type { RequestContext } from 'fyrqo/server'

/** Runs once the billing server listens, before it answers (RFC 0031 §5). */
export async function onStart() {
  console.log('billing: ready')
}

/** Every billing request gets the currency it bills in. */
async function currency(_ctx: RequestContext) {
  return { locals: { currency: 'EUR' } }
}

export const before = [currency]
