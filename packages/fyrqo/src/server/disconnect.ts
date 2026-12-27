import { isLeft } from '#config/left'

/**
 * A client that goes away mid-request aborts the request's signal (RFC 0031 §9), and the work made with that signal
 * rejects with the abort. That is not an error of the app's: as Node's `http`, Fastify and Hono treat it, it goes to
 * neither `handleError` nor the error log. Any other error stays the app's, the client gone or not.
 */

/** Whether `error` is the abort of `request`'s signal because its client went away, or says that nobody is there. */
export function clientGone(error: unknown, request: Pick<Request, 'signal'>): boolean {
  if (isLeft(error)) return true
  const signal = request.signal
  if (!signal.aborted) return false
  if (error === signal.reason) return true
  return error instanceof Error && error.name === 'AbortError'
}

/**
 * The answer to a request whose client left: nobody reads it. 499 ("client closed request") is what access logs and
 * metrics write for it by convention.
 */
export function goneResponse(request: Request, dev: boolean): Response {
  if (dev)
    console.info(
      `[fyrqo] ${request.method} ${new URL(request.url).pathname}: the client disconnected`,
    )
  return new Response(null, { status: 499 })
}
