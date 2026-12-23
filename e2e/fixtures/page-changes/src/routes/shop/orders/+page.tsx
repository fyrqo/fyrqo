import type { PageProps, RequestContext } from 'fyrqo'

export const head = { title: 'Orders' }

/** Counts how often the page is made: another number each time. */
export async function loader(ctx: RequestContext) {
  const made = ((await ctx.kv.get<number>('shop')) ?? 0) + 1
  await ctx.kv.set('shop', made)
  return { made }
}

export default function Orders(props: PageProps<ReturnType<typeof loader>>) {
  return <h1>{props.data.made} orders</h1>
}
