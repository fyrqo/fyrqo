import {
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
  let waiting: Uint8Array[] | undefined = session ? [] : undefined
  let deadline: ReturnType<typeof setTimeout> | undefined
  const close = (): void => {
    if (closed) return
    closed = true
    waiting = undefined
    clearTimeout(deadline)
    void reader.cancel().catch(() => {})
    void writer.abort().catch(() => {})
    end()
  }
  const write = (bytes: Uint8Array): void => {
    void writer.write(bytes).then(() => {
      queued -= bytes.length - 4
    }, close)
  }
  const send = (text: string): void => {
    if (closed) return
    if (text.length > limits.maxMessageBytes) {
      close()
      return
    }
    const body = encoder.encode(text)
    queued += body.length
    if (body.length > limits.maxMessageBytes || queued > limits.maxQueuedBytes) {
      close()
      return
    }
    const bytes = new Uint8Array(4 + body.length)
    new DataView(bytes.buffer).setUint32(0, body.length)
    bytes.set(body, 4)
    if (waiting) waiting.push(bytes)
    else write(bytes)
  }
  const ready = (): void => {
    clearTimeout(deadline)
    for (const bytes of waiting ?? []) write(bytes)
    waiting = undefined
  }
  if (session) {
    deadline = setTimeout(close, REQUEST_TIMEOUT)
    session.attach(send)
  } else void writer.write(new Uint8Array(4)).catch(close)
  void writer.closed.then(close, close)
  void readFrames(reader, limits.maxMessageBytes, onFrame, session ? ready : undefined).then(
    close,
    close,
  )
  return { send, close }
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
    ) {
      if (new URL(url).protocol !== 'https:') throw new Error('WebTransport requires HTTPS')
      const transport: NativeTransport = options.create
        ? options.create(url)
        : new WebTransport(url)
      let link: ReturnType<typeof channelStream> | undefined
      let closed = false
      const close = (): void => {
        if (closed) return
        closed = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', close)
        link?.close()
        transport.close()
        onClose()
      }
      const timer = setTimeout(close, timeout)
      void transport.closed.then(close, close)
      signal?.addEventListener('abort', close, { once: true })
      try {
        await transport.ready
        if (closed) throw new Error('WebTransport closed')
        const stream = await transport.createBidirectionalStream()
        if (closed) throw new Error('WebTransport closed')
        link = channelStream(
          stream,
          limits,
          (text) => {
            clearTimeout(timer)
            onFrame(text)
          },
          close,
        )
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
    if (accepted.session) await accepted.session.hub.close(accepted.session)
  }
}
