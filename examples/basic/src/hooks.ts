import type { Handle, Init } from 'fyrqo/server'

/** Runs for every request: here, it times the response. */
export const handle: Handle = async ({ ctx, resolve }) => {
  const started = performance.now()
  ctx.locals.requestStart = started
  const response = await resolve(ctx)
  response.headers.set('server-timing', `app;dur=${(performance.now() - started).toFixed(1)}`)
  return response
}

/** Runs once before the first request (readiness waits for it): here, it checks the bindings are there. */
export const init: Init = async ({ env }) => {
  if (typeof env !== 'object') throw new Error('no env bindings')
}
