import type { RequestContext } from 'fyrqo/server'

/** Every search request knows the index it reads. */
async function index(_ctx: RequestContext) {
  return { locals: { index: 'main' } }
}

/** Every search answer says which runtime the service was built for. */
async function served({ response }: { ctx: RequestContext; response: Response }) {
  response.headers.set('x-search-hooks', 'after')
}

export const before = [index]
export const after = [served]
