import type { RequestContext } from 'fyrqo/server'
import { recentFactor } from '../../../auth/step.ts'

export const guard = recentFactor

export function GET(ctx: RequestContext) {
  return Response.json(
    { user: ctx.session.get('user') },
    { headers: { 'cache-control': 'no-store' } },
  )
}
