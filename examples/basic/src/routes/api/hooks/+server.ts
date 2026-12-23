import { route, s } from 'fyrqo/openapi'
import { json, type RequestContext } from 'fyrqo/server'

/**
 * Runs before the handler: what it returns in `locals` the handler reads. A hook can answer itself, too: then neither
 * the handler nor the hooks after it run, and the `after` hooks still do. The headers it set go out with its answer.
 * (The global hooks are in examples/rust-app, so this example's benchmark measures the framework, not hooks.)
 */
async function tagRoute(ctx: RequestContext) {
  const name = ctx.url.searchParams.get('name')
  if (name === 'nobody') {
    ctx.setHeader('www-authenticate', 'Bearer')
    return json({ refused: name }, { status: 401 })
  }
  return { locals: { route: name ?? 'anyone' } }
}

/** A method's own hook: after validation, with the typed input. */
async function tagMethod(_ctx: RequestContext, input: { body: { note: string } }) {
  return { locals: { note: input.body.note.toUpperCase() } }
}

/** Runs on this route's responses, the method's own `after` first. */
async function stampRoute({ response }: { ctx: RequestContext; response: Response }) {
  response.headers.set('x-hooks-route', 'stamped')
}

export const before = [tagRoute]
export const after = [stampRoute]

/**
 * GET /api/hooks: the locals the `before` hook set, and the route's id (`ctx.route.id`). Work handed to `ctx.defer` runs after the response, so
 * nothing of it shows here. `bun run e2e:rust` compares both runtimes.
 */
export async function GET(ctx: RequestContext) {
  ctx.defer(async () => {
    ctx.locals.after = 'the response'
  })
  return json({ route: ctx.locals.route, id: ctx.route.id })
}

/** POST /api/hooks: the method's `before` runs after the body is validated, and its `after` first of all. */
export const POST = route(
  { body: s.object({ note: s.string() }), before: [tagMethod], after: [stampRoute] },
  async (ctx) => json({ route: ctx.locals.route, note: ctx.locals.note }),
)
