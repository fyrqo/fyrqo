import { json, type RequestContext } from 'fyrqo/server'

export async function GET(ctx: RequestContext) {
  return json({ rows: await ctx.db.query('SELECT 1'), dialect: ctx.db.dialect })
}
