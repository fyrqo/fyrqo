/**
 * A request's body on the Node host. The app takes it from the connection piece by piece. What the app leaves there
 * is dropped with its answer: the next request on the connection comes behind it, and behind a proxy that is another
 * visitor's.
 */
import { constants } from 'node:http2'
import { BODY_LIMIT, BODY_READ_PAUSE } from '#config/defaults'
import { endSocket } from '../end-socket.ts'
import type { NodeRequest } from './node.ts'

export interface RequestBody {
  /** Made when something reads the body. Once: a stream is read once. */
  stream(): ReadableStream<Uint8Array>
  /** All of it at once, in place of the stream. */
  whole(): Promise<Uint8Array<ArrayBuffer>>
  /** Whether more is to come than the server reads for nothing: then the connection ends with the answer. */
  tooLong(): boolean
  /** Call it with the answer's status, once the whole answer is written. */
  answered(status: number): void
}

/** Who takes the pieces: the stream, or `whole`. */
type Reader = Pick<ReadableStreamDefaultController<Uint8Array>, 'enqueue' | 'close' | 'error'>

const dropped = (): Error =>
  new Error("The request's body was dropped after the answer: read it before you answer")

/** The app's side of a body. */
interface Side {
  /** `to` gets the pieces from here on. */
  take(to: Reader): void
  /** `to` is ready for the next one. */
  pull(to: Reader): void
  /** The app wants no more. */
  leave(): void
}

/** Nothing is read ahead: a body the app never asks for stays where it is. */
const streamOf = ({ take, pull, leave }: Side): ReadableStream<Uint8Array> =>
  new ReadableStream({ start: take, pull, cancel: leave }, { highWaterMark: 0 })

const wholeOf = ({ take, pull }: Side): Promise<Uint8Array<ArrayBuffer>> =>
  new Promise((resolve, reject) => {
    const pieces: Uint8Array[] = []
    const to: Reader = {
      enqueue(piece) {
        if (piece) pieces.push(piece)
        pull(to)
      },
      close: () => resolve(joined(pieces)),
      error: reject,
    }
    take(to)
    pull(to)
  })

function joined(pieces: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const all = new Uint8Array(pieces.reduce((size, piece) => size + piece.byteLength, 0))
  let at = 0
  for (const piece of pieces) {
    all.set(piece, at)
    at += piece.byteLength
  }
  return all
}

/** `req`'s body. When the client leaves halfway, `client` aborts, and the app's read fails with that abort. */
export function requestBody(req: NodeRequest, client: AbortController): RequestBody {
  /** The app's side of the stream, until it has everything or gets no more. */
  let app: Reader | undefined
  /** The answer has gone out, and what the app has not begun to read is dropped. */
  let over = false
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
        if (req.stream && answered) {
          // HTTP/2 ends the request's own stream, once the answer has gone out: Node drops one that still waits.
          if (req.stream.state.localClose) req.stream.close()
          // The client does not take it, and goes on.
          else if (left < 0) req.stream.close(constants.NGHTTP2_CANCEL)
          return
        }
        if (left >= 0) return
        if (answered) end()
        else req.pause()
      })
      // HTTP/2 also ends the body of a request that was broken off.
      .once('end', () => (req.aborted ? gone() : finish((to) => to.close())))
      .once('close', gone)
  }
  /** The app gets no more: the rest is read for nothing. */
  const drop = (): void => {
    over = true
    finish((to) => listening && to.error(dropped()))
    listen()
    req.resume()
  }
  const side: Side = {
    take(to) {
      if (!over) app = to
    },
    pull(to) {
      if (!app) to.error(dropped())
      else if (!listening && (req.destroyed || req.aborted)) gone()
      else {
        clearTimeout(pause)
        waiting = true
        listen()
        req.resume()
      }
    },
    leave() {
      app = undefined
      drop()
    },
  }
  return {
    stream: () => streamOf(side),
    whole: () => wholeOf(side),
    tooLong: () =>
      !req.stream && !req.complete && Number(req.headers['content-length']) > BODY_LIMIT,
    answered(status) {
      if (req.complete) {
        // Nobody waits behind it. Node itself drops what the app has not begun to read.
        if (!listening) {
          over = true
          app = undefined
        }
        return
      }
      answered = true
      // What came before the answer says nothing about whether the client takes it.
      if (req.stream) left = BODY_LIMIT
      // Node no longer tells an answered request that its connection has closed.
      if (!req.stream) req.socket.once('close', gone).destroySoon = end
      if (!listening || !app || status >= 400) drop()
      else if (!waiting) pause = setTimeout(drop, BODY_READ_PAUSE)
    },
  }
}
