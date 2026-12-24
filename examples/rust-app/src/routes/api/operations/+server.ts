import { route, s } from 'fyrqo/openapi'

const Order = s.object({ away: s.boolean().optional(), fail: s.boolean().optional() })

/** `away` turns `ready` in src/hooks.ts off and on; `fail` sends the job `tally`, which does as it says. */
export const POST = route({ body: Order }, async (ctx, { body }) => {
  if (body.away === true) await ctx.kvs.scratch.set('away', true, { ttl: 30 })
  if (body.away === false) await ctx.kvs.scratch.delete('away')
  if (body.fail !== undefined) await ctx.jobs.send('tally', { fail: body.fail })
  return { taken: true }
})
