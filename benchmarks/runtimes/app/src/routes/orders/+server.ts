import { route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'

const Order = s.object({
  customer: s.string().min(1),
  lines: s.array(s.object({ sku: s.string(), count: s.integer().min(1), price: s.number() })),
})

/** A JSON body, checked against a schema before the handler runs. */
export const POST = route({ body: Order }, (_ctx, { body }) => {
  let total = 0
  for (const line of body.lines) total += line.count * line.price
  return json({ customer: body.customer, total })
})
