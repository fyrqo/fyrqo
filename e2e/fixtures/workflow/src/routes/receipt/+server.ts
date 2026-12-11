import { json, type RequestContext } from 'fyrqo/server'

/** The list a visitor reads: not what a payment answers with. */
export function GET() {
  return new Response('<!doctype html><title>Receipts</title><h1>Receipts</h1>', {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  })
}

/** Takes a payment and answers with its result, as JSON. */
export async function POST(ctx: RequestContext) {
  const data = await ctx.request.formData()
  return json({ paid: String(data.get('amount') ?? '') })
}
