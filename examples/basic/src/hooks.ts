import type { Handle, Init } from 'fyrqo/server'

/** Runs for every request: here, it times the response and names the route that answers (none for a 404). */
export const handle: Handle = async ({ ctx, resolve }) => {
  const started = performance.now()
  ctx.locals.requestStart = started
  const route = ctx.route.id
  const response = await resolve(ctx)
  if (route) response.headers.set('x-route', route)
  response.headers.set('server-timing', `app;dur=${(performance.now() - started).toFixed(1)}`)
  return response
}

/** Runs once before the first request (readiness waits for it): here, it checks the bindings are there. */
export const init: Init = async ({ env }) => {
  if (typeof env !== 'object') throw new Error('no env bindings')
}
