import {
  REALTIME_CLOSE_TIMEOUT,
  REALTIME_MAX_MESSAGE_BYTES,
  REALTIME_MAX_QUEUED_BYTES,
  REQUEST_TIMEOUT,
} from '#config/defaults'
import { CHANNEL_PREFIX, webTransportHost } from './protocol.ts'
import type { Session } from './server.ts'

interface Stream {
  readable: ReadableStream<Uint8Array>
  writable: WritableStream<Uint8Array>
}
interface NativeTransport {
  ready: Promise<unknown>
  closed: Promise<unknown>
  createBidirectionalStream(): Promise<Stream>
  close(): void
}

interface Limits {
  maxMessageBytes: number
  maxQueuedBytes: number
}

interface Options extends Partial<Limits> {
  /** Supply a host implementation or customize the browser's WebTransport constructor. */
  create?: (url: string) => NativeTransport
  /** Deadline in milliseconds for the initial connection and hello. */
  timeout?: number
}

const encoder = /* @__PURE__ */ new TextEncoder()

// A zero length opens the client stream. A QUIC peer doesn't see a new stream until the first
// byte is sent, so waiting silently for the server's hello would deadlock both peers.
async function readFrames(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  max: number,
  onFrame: (text: string) => void | Promise<void>,
  preface?: () => void,
): Promise<void> {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const header = new Uint8Array(4)
  let target = header
  let offset = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) return
    for (let i = 0; i < value.length; ) {
      const take = Math.min(target.length - offset, value.length - i)
      target.set(value.subarray(i, i + take), offset)
      offset += take
      i += take
      if (offset !== target.length) continue
      offset = 0
      if (target === header) {
        const size = new DataView(header.buffer).getUint32(0)
        if (preface) {
          if (size !== 0) throw new Error('Missing WebTransport preface')
          preface()
          preface = undefined
        } else {
          if (!size || size > max) throw new RangeError('Invalid WebTransport frame length')
          target = new Uint8Array(size)
        }
      } else {
        await onFrame(decoder.decode(target))
        target = header
      }
    }
  }
}

function channelStream(
  stream: Stream,
  limits: Limits,
  onFrame: (text: string) => void | Promise<void>,
  end: () => void,
  session?: Session,
) {
  const reader = stream.readable.getReader()
  const writer = stream.writable.getWriter()
  let closed = false
  let queued = 0
  let drained: (() => void) | undefined
  let waiting: Uint8Array[] | undefined = session ? [] : undefined
  let deadline: ReturnType<typeof setTimeout> | undefined
  /** The stream is over. */
  const stop = (): void => {
    closed = true
    waiting = undefined
    clearTimeout(deadline)
    deadline = undefined
    // Only a host cuts its stream. A client ends its whole session, and Chrome's tab crashes when a write is
    // aborted in the same step.
    if (session) {
      void reader.cancel().catch(() => {})
      void writer.abort().catch(() => {})
    }
    end()
  }
  /** Gives up on a peer that takes nothing from here on. */
  const wait = (): void => {
    clearTimeout(deadline)
    deadline = setTimeout(stop, REALTIME_CLOSE_TIMEOUT)
  }
  /**
   * Takes no more frames. Those it has still arrive: a client's stream is over when the server has read the last
   * and ends it, and a server's when the last is written.
   */
  const finish = (): void => {
    if (closed) return
    ready()
    closed = true
    wait()
    void writer.close().then(session && stop, () => {})
  }
  const close = session ? stop : finish
  const write = (bytes: Uint8Array): void => {
    void writer.write(bytes).then(
      () => {
        queued -= bytes.length - 4
        drained?.()
        if (closed && deadline) wait()
      },
      () => {},
    )
  }
  // One message of a client has a limit. A server limits what waits and not one frame, as on every transport.
  const most = session ? Number.POSITIVE_INFINITY : limits.maxMessageBytes
  /** `false`: the frame was not taken, and the stream ends. */
  const send = (text: string): boolean => {
    if (closed) return false
    // Text is never shorter in UTF-8: a frame over the limit need not be encoded to know.
    const body = text.length > most ? undefined : encoder.encode(text)
    if (
      !body ||
      body.length > most ||
      (session ? queued : queued + body.length) > limits.maxQueuedBytes
    ) {
      close()
      return false
    }
    queued += body.length
    const bytes = new Uint8Array(4 + body.length)
    new DataView(bytes.buffer).setUint32(0, body.length)
    bytes.set(body, 4)
    if (waiting) waiting.push(bytes)
    else write(bytes)
    return true
  }
  const ready = (): void => {
    clearTimeout(deadline)
    for (const bytes of waiting ?? []) write(bytes)
    waiting = undefined
  }
  if (session) {
    session.hangUp = finish
    deadline = setTimeout(stop, REQUEST_TIMEOUT)
    session.attach(send, {
      get bufferedAmount() {
        return queued
      },
      drained(fn) {
        drained = fn
      },
    })
  } else void writer.write(new Uint8Array(4)).catch(() => {})
  // A stream that breaks fails its writes too.
  void writer.closed.catch(stop)
  const largest = session ? limits.maxMessageBytes : Number.POSITIVE_INFINITY
  // A client that sends no more still gets the answers to its last calls.
  void readFrames(reader, largest, onFrame, session ? ready : undefined).then(
    session ? finish : stop,
    stop,
  )
  return { send, close, stop }
}

/** Opt in to one reliable, ordered WebTransport stream per channel via connect(name, { transport: webTransport() }). */
export function webTransport(options: Options = {}) {
  const limits = {
    maxMessageBytes: options.maxMessageBytes ?? REALTIME_MAX_MESSAGE_BYTES,
    maxQueuedBytes: options.maxQueuedBytes ?? REALTIME_MAX_QUEUED_BYTES,
  }
  const timeout = options.timeout ?? REQUEST_TIMEOUT
  for (const value of [...Object.values(limits), timeout]) {
    if (!Number.isSafeInteger(value) || value <= 0)
      throw new RangeError('WebTransport limits and timeout must be positive integers')
  }
  return {
    ...limits,
    size: (text: string) => encoder.encode(text).length,
    async open(
      _name: string,
      url: string,
      onFrame: (text: string) => void,
      onClose: () => void,
      signal?: AbortSignal,
    ): Promise<{ send(text: string): boolean; close(): void }> {
      if (new URL(url).protocol !== 'https:') throw new Error('WebTransport requires HTTPS')
      const transport: NativeTransport = options.create
        ? options.create(url)
        : new WebTransport(url)
      let link: ReturnType<typeof channelStream> | undefined
      const over = new AbortController()
      /** The session is over, or never began. */
      const close = (): void => {
        if (over.signal.aborted) return
        over.abort()
        clearTimeout(timer)
        link?.stop()
        transport.close()
        onClose()
      }
      const cancel = (): void => (link ? link.close() : close())
      const timer = setTimeout(close, timeout)
      void transport.closed.then(close, close)
      signal?.addEventListener('abort', cancel, { signal: over.signal })
      /**
       * The page goes away. Chrome sometimes drops its sessions then without a word to the server, so the stream ends
       * here, behind the page's own last messages: a page that was visible tells its `visibilitychange` listeners next,
       * and the one added now comes last.
       */
      const leave = (): void => {
        if (document.hidden) cancel()
        else document.addEventListener('visibilitychange', cancel, { signal: over.signal })
      }
      try {
        await transport.ready
        if (over.signal.aborted) throw new Error('WebTransport closed')
        const stream = await transport.createBidirectionalStream()
        if (over.signal.aborted) throw new Error('WebTransport closed')
        link = channelStream(
          stream,
          limits,
          (text) => {
            clearTimeout(timer)
            onFrame(text)
          },
          close,
        )
        globalThis.addEventListener?.('pagehide', leave, { signal: over.signal })
        return link
      } catch (error) {
        close()
        throw error
      }
    },
  }
}

/** Serve an accepted WebTransport stream through the normal HTTPS channel handler and its authorization hooks. Resolves when the stream ends or the handler refuses it. */
export async function acceptWebTransport(
  handler: (request: Request, platform: unknown) => Promise<Response>,
  request: Request,
  stream: Stream,
  platform: Record<string, unknown> = {},
): Promise<Response> {
  const accepted: { session?: Session; limits?: Limits } = {}
  try {
    const url = new URL(request.url)
    if (
      request.method !== 'GET' ||
      url.protocol !== 'https:' ||
      !url.pathname.startsWith(CHANNEL_PREFIX) ||
      request.signal.aborted
    )
      return new Response(null, { status: 400 })
    const response = await handler(request, {
      ...platform,
      [webTransportHost](session: Session, maxMessageBytes: number, maxQueuedBytes: number) {
        accepted.session = session
        accepted.limits = { maxMessageBytes, maxQueuedBytes }
      },
    })
    const { session, limits } = accepted
    if (response.status !== 204 || !session || !limits || request.signal.aborted) return response
    await new Promise<void>((resolve) => {
      const controller = new AbortController()
      const link = channelStream(
        stream,
        limits,
        (text) => session.receive(text, limits.maxMessageBytes),
        () => {
          controller.abort()
          resolve()
        },
        session,
      )
      request.signal.addEventListener('abort', link.close, {
        once: true,
        signal: controller.signal,
      })
    })
    return response
  } finally {
    if (!stream.readable.locked) void stream.readable.cancel().catch(() => {})
    if (!stream.writable.locked) void stream.writable.abort().catch(() => {})
    await accepted.session?.left()
  }
}
