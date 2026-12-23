/** What fails on a server with nobody there to hear of it. */
import { finished } from 'node:stream'
import { ReadableStream as WebStream } from 'node:stream/web'

/**
 * Calls `failed` with the error that breaks an answer's body half-way, on Bun and Node. The body stays as it is: a copy
 * of it would have no `Content-Length`, and a file would lose its fast way out.
 */
export function watchBody(body: ReadableStream, failed: (error: unknown) => void): void {
  // The global class by the name that Node's types know it by.
  if (body instanceof WebStream)
    finished(body, (error) => {
      if (error) failed(error)
    })
}
