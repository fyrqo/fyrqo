import type { RequestContext } from 'fyrqo/server'

async function identify(ctx: RequestContext) {
  return { locals: { requestId: ctx.requestId } }
}

export const before = [identify]
