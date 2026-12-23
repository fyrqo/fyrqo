import type { PageProps, RequestContext } from 'fyrqo'

export const head = { title: 'Votes' }

/** Counts how often the page is made, which tells when a browser has it ahead. */
export async function loader(ctx: RequestContext) {
  const made = ((await ctx.kv.get<number>('made')) ?? 0) + 1
  await ctx.kv.set('made', made)
  return { votes: (await ctx.kv.get<number>('votes')) ?? 0 }
}

export default function Votes(props: PageProps<ReturnType<typeof loader>>) {
  return <h1>{props.data.votes} votes</h1>
}
