/**
 * WebSocket upgrades for apps behind @fyrqo/serve. The app calls
 * `platform.upgradeWebSocket(request)` (the Deno API shape) and gets `{ socket, response }`;
 * each host binding implements it: Bun (`server.upgrade`), Deno (`Deno.upgradeWebSocket`),
 * Node (RFC 6455 over the `upgrade` event, below).
 */
import { createHash } from 'node:crypto'
import type { Socket } from 'node:net'
import { WEBSOCKET_FRAGMENTS, WEBSOCKET_IDLE_TIMEOUT } from '#config/defaults'
import { endSocket } from './end-socket.ts'

export interface ServerSocket {
  readonly bufferedAmount?: number
  send(text: string): void
  close(code?: number, reason?: string): void
  addEventListener(type: 'message', fn: (e: { data: unknown }) => void): void
  addEventListener(type: 'close', fn: () => void): void
}

export interface UpgradeOptions {
  /**
   * The largest message, in bytes. Node ends the connection (code 1009) before a larger one has come. The other hosts
   * hand it over, up to their own limit.
   */
  maxMessageBytes?: number
}

export type UpgradeWebSocket = (
  request: Request,
  options?: UpgradeOptions,
) => { socket: ServerSocket; response: Response }

/** A socket whose sends wait until the host has opened the connection. */
export class SocketShim implements ServerSocket {
  private out: ((text: string) => void) | null = null
  private closeFn: ((code?: number, reason?: string) => void) | null = null
  private queue: string[] = []
  private queued = 0
  private pending?: () => number
  get bufferedAmount(): number {
    return this.queued + (this.pending?.() ?? 0)
  }
  private listeners = {
    message: new Set<(e: { data: unknown }) => void>(),
    close: new Set<() => void>(),
  }
  private closed = false

  open(
    send: (text: string) => void,
    close: (code?: number, reason?: string) => void,
    pending?: () => number,
  ): void {
    if (this.closed) {
      close()
      return
    }
    if (pending) this.pending = pending
    this.queued = 0
    this.out = send
    this.closeFn = close
    for (const t of this.queue.splice(0)) send(t)
  }
  send(text: string): void {
    if (this.closed) return
    if (this.out) this.out(text)
    else {
      this.queued += Buffer.byteLength(text)
      this.queue.push(text)
    }
  }
  close(code?: number, reason?: string): void {
    if (!this.closed) this.closeFn?.(code, reason)
    this.ended()
  }
  addEventListener(
    type: 'message' | 'close',
    fn: ((e: { data: unknown }) => void) | (() => void),
  ): void {
    if (this.closed) {
      if (type === 'close' && fn.length === 0) Reflect.apply(fn, undefined, [])
      return
    }
    ;(this.listeners[type] as Set<typeof fn>).add(fn)
  }
  message(data: unknown): void {
    if (this.closed) return
    for (const fn of this.listeners.message) fn({ data })
  }
  ended(): void {
    if (this.closed) return
    this.closed = true
    this.queue.length = 0
    this.queued = 0
    for (const fn of this.listeners.close) fn()
    this.listeners.close.clear()
    this.listeners.message.clear()
  }
}

/** The status of a finished upgrade (Deno and Workers answer with a real 101). */
export const UPGRADED = 101

const upgradedResponses = new WeakSet<Response>()

/**
 * The response a host's `upgradeWebSocket` returns: the binding finishes the handshake itself.
 * A 200 placeholder, since Node's `Response` refuses status 101.
 */
export function upgradedResponse(): Response {
  const r = new Response(null, { status: 200 })
  upgradedResponses.add(r)
  return r
}

/** Whether `response` means "upgraded" (a marker from `upgradedResponse()`, or a real 101). */
export function isUpgraded(response: Response): boolean {
  return response.status === UPGRADED || upgradedResponses.has(response)
}

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

export function acceptKey(key: string): string {
  return createHash('sha1')
    .update(key + GUID)
    .digest('base64')
}

/** One unmasked frame, as a server sends it. */
function frame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length
  const header =
    len < 126
      ? Buffer.from([0x80 | opcode, len])
      : len < 65_536
        ? Buffer.from([0x80 | opcode, 126, len >> 8, len & 0xff])
        : (() => {
            const h = Buffer.alloc(10)
            h[0] = 0x80 | opcode
            h[1] = 127
            h.writeBigUInt64BE(BigInt(len), 2)
            return h
          })()
  return Buffer.concat([header, payload])
}

/** A control frame holds 125 bytes: two of the code, and as many whole characters of the reason as fit. */
function closeFrame(code: number, reason: string): Buffer {
  const body = Buffer.alloc(125)
  body.writeUInt16BE(code)
  const { written } = new TextEncoder().encodeInto(reason, body.subarray(2))
  return frame(0x8, body.subarray(0, 2 + written))
}

const TOO_LARGE = 'Message too large'

/** What has come and is not read yet. Its room doubles: a large message is not copied again for every piece of it. */
class Unread {
  private room: Buffer = Buffer.alloc(0)
  private size = 0
  get bytes(): Buffer {
    return this.room.subarray(0, this.size)
  }
  add(piece: Buffer): void {
    const size = this.size + piece.length
    if (this.size === 0) this.room = piece
    else {
      if (size > this.room.length) {
        const larger = Buffer.allocUnsafe(size * 2)
        this.room.copy(larger, 0, 0, this.size)
        this.room = larger
      }
      piece.copy(this.room, this.size)
    }
    this.size = size
  }
  /** The first `length` bytes are read. A connection that waits for its next message keeps no room. */
  take(length: number): void {
    this.size -= length
    this.room = this.size > 0 ? this.room.subarray(length) : Buffer.alloc(0)
  }
}

/**
 * A client out of reach closes nothing, so one that is silent is asked, and has a third of `idle` seconds to answer
 * before its connection is let go. Returns what to call when it was heard.
 */
function watched(socket: Socket, idle: number, open: () => boolean): () => void {
  let silent = 0
  const watch = setInterval(
    () => {
      if (++silent > 2) socket.destroy()
      else if (silent === 2 && open()) socket.write(frame(0x9, Buffer.alloc(0)))
    },
    (idle * 1000) / 3,
  )
  watch.unref()
  socket.once('close', () => clearInterval(watch))
  return () => {
    silent = 0
  }
}

/**
 * RFC 6455 server framing for Node's `upgrade` event: text and binary messages, fragments,
 * ping/pong, close, client masking required, a message size limit, and an end for a client that is `idle` seconds
 * silent and answers no ping.
 */
export function nodeWebSocket(
  socket: Socket,
  head: Buffer,
  maxBytes: number,
  idle: number = WEBSOCKET_IDLE_TIMEOUT,
): SocketShim {
  const shim = new SocketShim()
  const unread = new Unread()
  if (head.length > 0) unread.add(Buffer.from(head))
  let parts: Buffer[] = []
  let partsLen = 0
  let fragments = 0
  let ended = false
  /** A pong is on its way out, and the newest ping since. */
  let ponging = false
  let ping: Buffer | undefined
  const heard = watched(socket, idle, () => !ended && socket.writable)

  const end = (code = 1000, reason = ''): void => {
    if (ended) return
    ended = true
    parts = []
    unread.take(unread.bytes.length)
    socket.write(closeFrame(code, reason))
    endSocket(socket)
    shim.ended()
  }
  /** One pong at a time, then one for the newest ping: a client that doesn't read has no more of them waiting. */
  const pong = (payload: Buffer): void => {
    if (ponging) {
      ping = payload
      return
    }
    ponging = true
    socket.write(frame(0xa, payload), () => {
      ponging = false
      const next = ping
      ping = undefined
      if (next && !ended) pong(next)
    })
  }
  shim.open(
    (text) => {
      if (!ended && socket.writable) socket.write(frame(0x1, Buffer.from(text)))
    },
    end,
    () => socket.writableLength,
  )
  const consume = (chunk: Buffer) => {
    if (ended) return
    heard()
    unread.add(chunk)
    while (!ended) {
      const buf = unread.bytes
      if (buf.length < 2) return
      const b0 = buf[0] as number
      const b1 = buf[1] as number
      const fin = (b0 & 0x80) !== 0
      const opcode = b0 & 0x0f
      if ((b0 & 0x70) !== 0 || (b1 & 0x80) === 0) return end(1002) // RSV bits, unmasked client frame
      let len = b1 & 0x7f
      let at = 2
      if (len === 126) {
        if (buf.length < 4) return
        len = buf.readUInt16BE(2)
        at = 4
      } else if (len === 127) {
        if (buf.length < 10) return
        const big = Number(buf.readBigUInt64BE(2))
        if (big > maxBytes) return end(1009, TOO_LARGE)
        len = big
        at = 10
      }
      if (opcode >= 8 && (!fin || len > 125)) return end(1002)
      if (opcode < 8 && (len > maxBytes || partsLen + len > maxBytes)) return end(1009, TOO_LARGE)
      if (buf.length < at + 4 + len) return
      const mask = buf.subarray(at, at + 4)
      const payload = Buffer.alloc(len)
      for (let i = 0; i < len; i++)
        payload[i] = (buf[at + 4 + i] as number) ^ (mask[i & 3] as number)
      unread.take(at + 4 + len)
      if (opcode === 0x8) return end(1000)
      if (opcode === 0x9) {
        pong(payload)
        continue
      }
      if (opcode === 0xa) continue
      if (opcode === 0x1 || opcode === 0x2 || opcode === 0x0) {
        if ((opcode === 0) !== fragments > 0) return end(1002)
        if (++fragments > WEBSOCKET_FRAGMENTS) return end(1009)
        if (len) parts.push(payload)
        partsLen += len
        if (fin) {
          fragments = 0
          const all = parts.length === 1 && parts[0] ? parts[0] : Buffer.concat(parts)
          parts = []
          partsLen = 0
          shim.message(all.toString('utf8'))
        }
        continue
      }
      return end(1002)
    }
  }
  socket.on('data', consume)
  if (head.length > 0) queueMicrotask(() => consume(Buffer.alloc(0)))
  socket.once('end', () => socket.end())
  socket.on('close', () => {
    ended = true
    shim.ended()
  })
  socket.on('error', () => socket.destroy())
  return shim
}
