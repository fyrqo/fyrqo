import type { RequestContext } from 'fyrqo/server'
import { desk } from '../../../../lib/desk.ts'

/** All that is under /api/desk goes to a service that answers by itself. */
export const GET = (ctx: RequestContext) => desk.handle(ctx.request)
export const POST = (ctx: RequestContext) => desk.handle(ctx.request)
