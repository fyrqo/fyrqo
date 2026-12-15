import { type Infer, s } from 'fyrqo/openapi'

/** An invoice: the schema billing validates with, and the type other services import (`import type`). */
export const InvoiceSchema = s.object({
  id: s.string(),
  cents: s.number(),
  currency: s.string(),
})

export type Invoice = Infer<typeof InvoiceSchema>
