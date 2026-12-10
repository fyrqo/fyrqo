import type { HeadData } from 'fyrqo'
import type { RequestContext } from 'fyrqo/server'

export const head: HeadData = { title: 'Edition' }

/** Cached in Workers KV (`isr.store`), regenerated in the background at most every 2 seconds. */
export const revalidate = 2

export async function loader(ctx: RequestContext) {
  const edition = ((await ctx.kv.get<number>('edition')) ?? 0) + 1
  await ctx.kv.set('edition', edition)
  return { edition }
}

export default function Edition(props: { data: { edition: number } }) {
  return <p class="edition">Edition {props.data.edition}</p>
}
