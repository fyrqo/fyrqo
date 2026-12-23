import type { RequestContext } from 'fyrqo'
import { error } from 'fyrqo/server'

export const head = { title: 'Billing' }

export async function loader(ctx: RequestContext) {
  if (ctx.url.searchParams.get('invoice') !== null) throw error(410, 'This invoice was deleted')
  return null
}

export default function BillingPage() {
  return <h1>No open invoices</h1>
}
