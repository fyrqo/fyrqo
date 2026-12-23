/** The names of the `data` options next to such `drivers`; `data-types.test.ts` runs tsc on this app. */
import type { RequestContext } from 'fyrqo/server'

export async function use(ctx: RequestContext): Promise<void> {
  // Named by the options: they are there, with nothing to check first.
  await ctx.kvs.sessions.get('a')
  await ctx.dbs.analytics.query('SELECT 1')
  // @ts-expect-error: `drivers` may have it or not
  await ctx.kvs.other.get('a')
}
