/**
 * The time limit for a request's body on `Bun.serve` where Bun can't be left to lift it: a large body waits in the
 * connection until the app takes it, over HTTP/2 the limit stays when the body has come, and over HTTPS it comes back
 * when the body came with the handshake. So it holds while the app waits for the body, and the request itself tells
 * when that is.
 */

/** What is used of a running `Bun.serve`. */
export interface BunServer {
  /** The connection's limit in seconds until its next request; 0: none. */
  timeout(request: Request, seconds: number): void
  /** `null` once the answer has gone out, or the client. */
  requestIP(request: Request): { address: string } | null
}

/** A request whose body the app may read. */
interface Reading {
  /** The request from Bun: a clone has the same connection. */
  request: Request
  srv: BunServer
  /** How long the client may be silent while the app waits. */
  seconds: number
  /** The answer goes out: the limit is no longer about the body. */
  answered: boolean
}

const readings = new WeakMap<Request, Reading>()

/** Waits for `read`, the body or a piece of it, with the limit on. */
async function timed<T>(request: Request, read: Promise<T>): Promise<T> {
  const reading = readings.get(request)
  if (!reading || reading.answered) return read
  reading.srv.timeout(reading.request, reading.seconds)
  try {
    return await read
  } finally {
    if (!reading.answered) reading.srv.timeout(reading.request, 0)
  }
}

/**
 * What a request from Bun is made: one whose methods time what they read. Copies come here too, they read `body`.
 * A request with a body of our own instead would cost half as much again as the whole of a small POST.
 */
class TimedRequest extends Request {
  override arrayBuffer() {
    return timed(this, super.arrayBuffer())
  }
  override blob() {
    return timed(this, super.blob())
  }
  override bytes() {
    return timed(this, super.bytes())
  }
  override formData() {
    return timed(this, super.formData())
  }
  override json() {
    return timed(this, super.json())
  }
  override text() {
    return timed(this, super.text())
  }

  override get body() {
    if (!super.body) return null
    let reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>> | undefined
    // Opened by the first read: `request.json()` still works after a look at `request.body`.
    const open = () => {
      reader ??= super.body?.getReader()
      if (!reader) throw new TypeError('The body has already been read')
      return reader
    }
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>(
      {
        pull: async (controller) => {
          const { done, value } = await timed(this, open().read())
          if (done) controller.close()
          else controller.enqueue(value)
        },
        cancel: (reason) => open().cancel(reason),
      },
      { highWaterMark: 0 },
    )
    Object.defineProperty(this, 'body', { value: body })
    return body
  }

  override clone() {
    const copy = super.clone()
    const reading = readings.get(this)
    if (reading) time(copy, reading)
    return copy
  }
}

function time(request: Request, reading: Reading): void {
  readings.set(request, reading)
  Object.setPrototypeOf(request, TimedRequest.prototype)
}

/** Limits the client to `seconds` of silence whenever the app waits for the body of `request`, until `endReads`. */
export function timeReads(request: Request, srv: BunServer, seconds: number): void {
  if (request.method === 'GET' || request.method === 'HEAD') return
  time(request, { request, srv, seconds, answered: false })
}

/** The answer goes out: a read that ends now leaves the connection's limit alone. */
export function endReads(request: Request): void {
  const reading = readings.get(request)
  if (reading) reading.answered = true
}
