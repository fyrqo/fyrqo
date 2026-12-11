import type { PageProps, RequestContext } from 'fyrqo'

interface Result {
  customer: string
  amount: string
  /** The field that is wrong, if one is. */
  wrong?: 'customer' | 'amount'
}

/** Checks the invoice and answers on the same URL, as a form that shows its errors in place does. */
export async function action(ctx: RequestContext): Promise<Result> {
  const data = await ctx.request.formData()
  const customer = String(data.get('customer') ?? '')
  const amount = String(data.get('amount') ?? '')
  if (!customer) return { customer, amount, wrong: 'customer' }
  if (!/^\d+$/.test(amount)) return { customer, amount, wrong: 'amount' }
  return { customer, amount }
}

/**
 * A long form: the customer at the top, the amount and the button two screens below. A wrong customer is marked
 * (`aria-invalid`); a wrong amount only gets a message next to it; a saved invoice says so at the top.
 */
export default function Invoice(props: PageProps & { form?: Result }) {
  const form = props.form
  return (
    <>
      <h1>Invoice</h1>
      {form && !form.wrong ? (
        <p id="saved" tabindex="-1" autofocus>
          Saved
        </p>
      ) : null}
      <form method="post">
        <input
          name="customer"
          aria-label="Customer"
          value={form?.customer ?? 'Ada'}
          aria-invalid={form?.wrong === 'customer' ? 'true' : undefined}
          autofocus
        />
        <div style="block-size: 1800px" />
        <input name="amount" aria-label="Amount" value={form?.amount ?? ''} />
        {form?.wrong === 'amount' ? (
          <p id="error" role="alert">
            Enter the amount in digits.
          </p>
        ) : null}
        <button type="submit">Send</button>
      </form>
      <div style="block-size: 1200px" />
    </>
  )
}
