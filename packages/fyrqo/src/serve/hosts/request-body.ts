/**
 * A request's body on the Node host. The app takes it from the connection piece by piece. What the app leaves there
 * is dropped with its answer: the next request on the connection comes behind it, and behind a proxy that is another
 * visitor's.
 */
import { BODY_LIMIT, BODY_READ_PAUSE } from '#config/defaults'
import { endSocket } from '../end-socket.ts'
import type { NodeRequest } from './node.ts'

export interface RequestBody {
  stream: ReadableStream<Uint8Array>
  /** Whether more is to come than the server reads for nothing: then the connection ends with the answer. */
  tooLong(): boolean
  /** Call it with the answer's status, once the whole answer is written. */
  answered(status: number): void
}

type Reader = ReadableStreamDefaultController<Uint8Array>

const dropped = (): Error =>
  new Error("The request's body was dropped after the answer: read it before you answer")

/** `req`'s body. When the client leaves halfway, `client` aborts, and the app's read fails with that abort. */
export function requestBody(req: NodeRequest, client: AbortController): RequestBody {
  /** The app's side of the stream, until it has everything or gets no more. */
  let app: Reader | undefined
  let listening = false
  /** The app waits for a piece. */
  let waiting = false
  let answered = false
  /** How much is still read for nothing. */
  let left = BODY_LIMIT
  let pause: ReturnType<typeof setTimeout> | undefined

  const finish = (last: (app: Reader) => void): void => {
    clearTimeout(pause)
    if (answered && !req.stream) req.socket.off('close', gone)
    if (app) last(app)
    app = undefined
  }
  const gone = (): void =>
    finish((to) => {
      client.abort()
      to.error(client.signal.reason)
    })
  /** Ends the connection behind the answer. Until the client ends it too, all that comes is read. */
  const end = (): void => {
    left = Number.POSITIVE_INFINITY
    endSocket(req.socket)
  }
  const listen = (): void => {
    if (listening) return
    listening = true
    req
      .on('data', (piece: Uint8Array) => {
        if (app) {
          req.pause()
          waiting = false
          if (answered) pause = setTimeout(drop, BODY_READ_PAUSE)
          app.enqueue(new Uint8Array(piece.buffer, piece.byteOffset, piece.byteLength))
          return
        }
        left -= piece.byteLength
        if (left >= 0) return
        if (answered) end()
        else req.pause()
      })
      // HTTP/2 also ends the body of a request that was broken off.
      .once('end', () => (req.aborted ? gone() : finish((to) => to.close())))
      .once('close', gone)
  }
  /** The app gets no more. On HTTP/1.1 the rest has to be read; HTTP/2 closes the request's own stream. */
  const drop = (): void => {
    finish((to) => listening && to.error(dropped()))
    if (answered && req.stream) return void req.stream.close()
    listen()
    req.resume()
  }
  return {
    // Nothing is read ahead: a body the app never asks for stays where it is.
    stream: new ReadableStream<Uint8Array>(
      {
        start(controller) {
          app = controller
        },
        pull(controller) {
          if (!app) return controller.error(dropped())
          if (!listening && (req.destroyed || req.aborted)) return gone()
          clearTimeout(pause)
          waiting = true
          listen()
          req.resume()
        },
        cancel() {
          app = undefined
          drop()
        },
      },
      { highWaterMark: 0 },
    ),
    tooLong: () =>
      !req.stream && !req.complete && Number(req.headers['content-length']) > BODY_LIMIT,
    answered(status) {
      if (req.complete) {
        // Nobody waits behind it. Node itself drops what the app has not begun to read.
        if (!listening) app = undefined
        return
      }
      answered = true
      // Node no longer tells an answered request that its connection has closed.
      if (!req.stream) req.socket.once('close', gone).destroySoon = end
      if (!listening || !app || status >= 400) drop()
      else if (!waiting) pause = setTimeout(drop, BODY_READ_PAUSE)
    },
  }
}
