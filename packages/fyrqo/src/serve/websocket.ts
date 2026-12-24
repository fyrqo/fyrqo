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
  /** Calls `fn` once, when some of `bufferedAmount` has gone. */
  drained?(fn: () => void): void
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
  private onDrain: (() => void) | undefined
  get bufferedAmount(): number {
    return this.queued + (this.pending?.() ?? 0)
  }
  drained(fn: () => void): void {
    this.onDrain = fn
  }
  /** The host calls it whenever some of what waited has gone. */
  drain(): void {
    this.onDrain?.()
  }
  private listeners = {
    message: new Set<(e: { data: unknown }) => void>(),
    close: new Set<() => void>(),
  }
  private closed = false
  /** What the client gets of a connection that was closed before the host had opened it. */
  private last: { texts: string[]; code?: number | undefined; reason?: string | undefined } = {
    texts: [],
  }

  open(
    send: (text: string) => void,
    close: (code?: number, reason?: string) => void,
    pending?: () => number,
  ): void {
    if (this.closed) {
      const { texts, code, reason } = this.last
      for (const text of texts) send(text)
      close(code, reason)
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
    if (this.closed) return
    if (this.closeFn) this.closeFn(code, reason)
    else this.last = { texts: this.queue.splice(0), code, reason }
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
 * A client out of reach closes nothing, so one that is silent is asked (`ping`), and has a third of `idle` seconds to
 * answer before its connection is let go. One that takes what waits for it is there too. Returns what to call when it
 * was heard.
 */
function watched(socket: Socket, idle: number, ping: () => void): () => void {
  let silent = 0
  /** How much had gone at the last look, when more waited. */
  let gone: number | undefined
  const watch = setInterval(
    () => {
      const now = socket.bytesWritten - socket.writableLength
      if (gone !== undefined && now > gone) silent = 0
      gone = socket.writableLength > 0 ? now : undefined
      if (++silent > 2) socket.destroy()
      else if (silent === 2) ping()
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
 * Writes frames to `socket`, and keeps those that its client has no room for yet. Node makes one write of all that waits
 * in a socket, and tells only at its end that something has gone. So the socket gets one piece at a time.
 */
class Outbox {
  private frames: Buffer[] = []
  private size = 0
  /** Writes that have not ended. */
  private writes = 0
  /** `drained` hears of each write that has ended. */
  constructor(
    private readonly socket: Socket,
    private readonly drained: () => void,
  ) {}
  /** How many bytes wait, here and in the socket. */
  get length(): number {
    return this.size + this.socket.writableLength
  }
  write(frame: Buffer): void {
    // Nothing waits here that the network takes at once.
    if (this.size === 0 && (this.writes === 0 || this.socket.writableLength === 0)) this.next(frame)
    else {
      this.frames.push(frame)
      this.size += frame.length
    }
  }
  /** Goes ahead of what waits here. `written` runs when it has gone. */
  next(bytes: Buffer, written = this.written): void {
    this.writes++
    this.socket.write(bytes, written)
  }
  /** A write has ended. */
  readonly written = (): void => {
    if (--this.writes === 0 && this.size > 0) this.piece()
    this.drained()
  }
  private piece(): void {
    let size = 0
    let count = 0
    for (const frame of this.frames) {
      size += frame.length
      count++
      if (size >= this.socket.writableHighWaterMark) break
    }
    this.size -= size
    this.next(Buffer.concat(this.frames.splice(0, count), size))
  }
  /** Gives the socket all that waits: nothing comes after it but the end. */
  flush(): void {
    for (const frame of this.frames) this.socket.write(frame)
    this.clear()
  }
  clear(): void {
    this.frames = []
    this.size = 0
  }
}

/** One pong at a time, then one for the newest ping: a client that doesn't read has no more of them waiting. */
function pongs(outbox: Outbox, open: () => boolean): (payload: Buffer) => void {
  /** A pong is on its way out, and the newest ping since. */
  let ponging = false
  let ping: Buffer | undefined
  const pong = (payload: Buffer): void => {
    if (ponging) {
      ping = payload
      return
    }
    ponging = true
    outbox.next(frame(0xa, payload), () => {
      ponging = false
      outbox.written()
      const next = ping
      ping = undefined
      if (next && open()) pong(next)
    })
  }
  return pong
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
  const outbox = new Outbox(socket, () => shim.drain())
  /** Whether the client may still be sent something. */
  const open = (): boolean => !ended && socket.writable
  const pong = pongs(outbox, open)
  const heard = watched(socket, idle, () => {
    if (open()) outbox.next(frame(0x9, Buffer.alloc(0)))
  })

  const end = (code = 1000, reason = ''): void => {
    if (ended) return
    ended = true
    parts = []
    unread.take(unread.bytes.length)
    outbox.flush()
    socket.write(closeFrame(code, reason))
    endSocket(socket)
    shim.ended()
  }
  shim.open(
    (text) => {
      if (open()) outbox.write(frame(0x1, Buffer.from(text)))
    },
    end,
    () => outbox.length,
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
  socket.once('end', () => {
    outbox.flush()
    socket.end()
  })
  socket.on('close', () => {
    ended = true
    outbox.clear()
    shim.ended()
  })
  socket.on('error', () => socket.destroy())
  return shim
}
