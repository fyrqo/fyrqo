import type { RequestContext } from 'fyrqo/server'

/** Runs before every route, after its guards: `locals` it returns are the request's. */
async function tagApp(_ctx: RequestContext) {
  return { locals: { app: 'rust-app' } }
}

/** Runs on every response, pages and error pages included, after the route's and the layouts' own `after`. */
async function stampApp({ response }: { ctx: RequestContext; response: Response }) {
  response.headers.set('x-hooks', 'rust-app')
}

export const before = [tagApp]
export const after = [stampApp]
