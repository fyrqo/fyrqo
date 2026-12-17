import { route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'
import { InvoiceSchema } from '../../../invoice.ts'

/** GET /invoices/[id]: one invoice, its shape from the schema `Services['billing']` is typed by. */
export const GET = route(
  { params: s.object({ id: s.string() }), responses: { 200: InvoiceSchema } },
  async (ctx) => json({ id: ctx.params.id, cents: 1250, currency: ctx.locals.currency }),
)
