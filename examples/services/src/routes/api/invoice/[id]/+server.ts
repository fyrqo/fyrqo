import { createClient, type Services } from 'fyrqo/client'
import { json, type RequestContext } from 'fyrqo/server'
// Another service's types: an `import type` is never in the bundle, so the isolation check allows it.
import type { Invoice } from '../../../../../services/billing/invoice.ts'

/** GET /api/invoice/[id]: the web service asks billing, typed by `Services['billing']`. */
export async function GET(ctx: RequestContext<'/api/invoice/[id]'>) {
  const billing = createClient<Services['billing']>({
    baseUrl: process.env.BILLING_URL ?? 'http://127.0.0.1:3101',
  })
  const invoice: Invoice = await billing.get('/invoices/[id]', { params: { id: ctx.params.id } })
  return json({ invoice, via: 'web' })
}
