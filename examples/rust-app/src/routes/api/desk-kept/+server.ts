import type { RequestContext } from 'fyrqo/server'

export const revalidate = { after: 60, query: ['kind'] }

/** Answers without a type, whose copy the server keeps where they are a text. It stays JavaScript. */
export function GET({ url }: RequestContext) {
  const text = 'Grüße'
  if (url.searchParams.get('kind') === 'text') return new Response(text)
  return new Response(new Uint8Array([0, 200, 255, 254, 65]))
}
