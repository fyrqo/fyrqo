/** `server.limits.bodyBytes`, for the built server and `fyrqo dev`: a body that is too large is a 413 in both. */

import { errorJson } from '#config/http'

/** A request whose body is counted as it is read. */
export interface LimitedBody {
  request: Request
  /** The 413, once more than the limit has come: the answer in place of the app's, or of its error. */
  refused(): Response | undefined
}

const tooLarge = (limit: number): Response => {
  const refused = errorJson(413, `Request body is larger than ${limit} bytes`)
  refused.headers.set('connection', 'close')
  return refused
}

const never = (): undefined => undefined

/** The 413 for a body whose declared size is over the limit; else the request, its body counted where none is declared. */
export function limitBody(request: Request, limit: number): LimitedBody | Response {
  // These have no body to read, on any host (Fetch): most requests need no look at it.
  if (request.method === 'GET' || request.method === 'HEAD') return { request, refused: never }
  const declared = request.headers.get('content-length')
  if (declared !== null && Number(declared) > limit) return tooLarge(limit)
  if (declared !== null || !request.body) return { request, refused: never }
  let exceeded = false
  let seen = 0
  // A pull-based wrapper, not pipeThrough: a pipe left running after the error rejects
  // with nobody listening, which some hosts report as an unhandled rejection.
  const reader = request.body.getReader()
  const counted = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const { done, value } = await reader.read()
        if (done) return controller.close()
        seen += value.byteLength
        if (seen > limit) {
          exceeded = true
          void reader.cancel().catch(() => {})
          controller.error(new Error(`Request body over ${limit} bytes`))
        } else controller.enqueue(value)
      },
      cancel(reason) {
        return reader.cancel(reason)
      },
    },
    // Nothing is read ahead: a body the app never asks for stays with the host.
    { highWaterMark: 0 },
  )
  return {
    request: new Request(request, { body: counted, duplex: 'half' } as RequestInit),
    refused: () => (exceeded ? tooLarge(limit) : undefined),
  }
}
