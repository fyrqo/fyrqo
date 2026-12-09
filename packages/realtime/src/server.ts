/**
 * Channels on the TS runtime: `src/channels/<name>.ts` modules served at `/_fyrqo/ch/<name>`
 * over WebSocket, or Server-Sent Events plus POST where WebSockets aren't available. Rooms,
 * broadcast and presence live in an in-memory hub per process.
 */

import { validate } from '@fyrqo/openapi'
import type { Platform } from '@fyrqo/router'
import type { RealtimeOptions } from '@fyrqo/spec'
import type { Contract } from './channel.ts'
import {
  type ClientFrame,
  type Problem,
  parseFrame,
  problemOf,
  type ServerFrame,
} from './protocol.ts'

/** What a channel handler receives: this connection, its rooms, and the request it came from. */
export interface Conn {
  /** Unique per connection. Every connection is also in the room `conn:<id>`. */
  readonly id: string
  /** `ctx.locals` from hooks (`hooks.ts` runs before a channel connects). */
  readonly locals: Record<string, unknown>
  /** Route-like params: `{ name }` of the channel. */
  readonly url: URL
  /** The host's bindings for the request that opened this connection (`ctx.platform`). */
  readonly platform: Platform
  /** This connection's presence data (`set()` it; others see it in `presence()`). */
  readonly data: unknown
  /** Sends an event to this connection. */
  emit(event: string, data?: unknown): void
  join(room: string): void
  leave(room: string): void
  /** Sends to everyone in a room (this connection too, if it is in it). */
  to(room: string): { emit(event: string, data?: unknown): void }
  /** Sends to every connection of this channel. */
  broadcast(event: string, data?: unknown): void
  /** Presence data of a room's members, in join order. */
  presence(room: string): unknown[]
  set(data: unknown): void
}

export interface ChannelModule {
  contract?: Contract
  join?: (conn: Conn) => unknown
  leave?: (conn: Conn) => unknown
  [handler: string]: unknown
}

export type { RealtimeOptions } from '@fyrqo/spec'

type HttpLike = { status: number; message: string }
const isHttp = (e: unknown): e is HttpLike =>
  !!e &&
  typeof e === 'object' &&
  typeof (e as HttpLike).status === 'number' &&
  typeof (e as HttpLike).message === 'string'

class Session {
  readonly rooms = new Set<string>()
  data: unknown = null
  private buffer: string[] | null = []
  private sink: ((text: string) => void) | null = null
  private queue: Promise<void> = Promise.resolve()
  closed = false
  constructor(
    readonly id: string,
    readonly hub: Hub,
    readonly mod: ChannelModule,
    readonly locals: Record<string, unknown>,
    readonly url: URL,
    readonly platform: Platform,
  ) {}

  send(frame: ServerFrame): void {
    if (this.closed) return
    const text = JSON.stringify(frame)
    if (this.buffer) this.buffer.push(text)
    else this.sink?.(text)
  }

  attach(sink: (text: string) => void): void {
    this.sink = sink
    for (const text of this.buffer ?? []) sink(text)
    this.buffer = null
  }

  conn(): Conn {
    const s = this
    return {
      id: s.id,
      locals: s.locals,
      url: s.url,
      platform: s.platform,
      get data() {
        return s.data
      },
      emit: (e, d) => s.send({ t: 'emit', e, d: d ?? null }),
      join: (room) => s.hub.join(s, room),
      leave: (room) => s.hub.leave(s, room),
      to: (room) => ({ emit: (e, d) => s.hub.toRoom(room, { t: 'emit', e, d: d ?? null }) }),
      broadcast: (e, d) => s.hub.toAll({ t: 'emit', e, d: d ?? null }),
      presence: (room) => s.hub.presence(room),
      set: (data) => {
        s.data = data ?? null
      },
    }
  }

  /** Frames are handled one at a time, in order. */
  receive(text: string, max: number): void {
    this.queue = this.queue.then(() => this.handle(text, max))
  }

  private fail(problem: Problem, id?: number): void {
    this.send(id === undefined ? { t: 'error', problem } : { t: 'error', id, problem })
  }

  private async handle(text: string, max: number): Promise<void> {
    if (this.closed) return
    if (new TextEncoder().encode(text).byteLength > max)
      return this.fail(problemOf(413, 'Message too large'))
    const frame = parseFrame(text)
    if (!frame) return this.fail(problemOf(400, 'Invalid message'))
    if (frame.t === 'ping') return this.send({ t: 'pong' })
    const id = frame.t === 'rpc' ? frame.id : undefined
    const name = frame.t === 'rpc' ? frame.m : frame.e
    const contract = this.mod.contract
    const schemas = frame.t === 'rpc' ? contract?.rpc : contract?.client
    const reserved = name === 'join' || name === 'leave' || name === 'contract'
    const fn = reserved ? undefined : this.mod[name]
    if ((contract && !(schemas && Object.hasOwn(schemas, name))) || typeof fn !== 'function')
      return this.fail(
        problemOf(404, `Unknown ${frame.t === 'rpc' ? 'call' : 'event'} "${name}"`),
        id,
      )
    let data: unknown = frame.d
    const schema = frame.t === 'rpc' ? contract?.rpc[name]?.input : contract?.client[name]
    if (schema) {
      const r = validate(schema.toJsonSchema(), frame.d, '', false)
      if (r.issues.length > 0) return this.fail(problemOf(400, 'Invalid message', r.issues), id)
      data = r.value
    }
    try {
      const out = await (fn as (c: Conn, d: unknown) => unknown)(this.conn(), data)
      if (frame.t === 'rpc') this.send({ t: 'rpc', id: frame.id, d: out ?? null })
    } catch (e) {
      if (isHttp(e)) return this.fail(problemOf(e.status, e.message), id)
      console.error(`[fyrqo] channel ${this.url.pathname} ${name}:`, e)
      this.fail(problemOf(500), id)
    }
  }
}

/** Connections, rooms and presence of one channel. */
export class Hub {
  readonly sessions = new Map<string, Session>()
  private rooms = new Map<string, Set<Session>>()

  join(s: Session, room: string): void {
    let set = this.rooms.get(room)
    if (!set) {
      set = new Set()
      this.rooms.set(room, set)
    }
    set.add(s)
    s.rooms.add(room)
  }
  leave(s: Session, room: string): void {
    const set = this.rooms.get(room)
    set?.delete(s)
    if (set?.size === 0) this.rooms.delete(room)
    s.rooms.delete(room)
  }
  toRoom(room: string, frame: ServerFrame): void {
    for (const s of this.rooms.get(room) ?? []) s.send(frame)
  }
  toAll(frame: ServerFrame): void {
    for (const s of this.sessions.values()) s.send(frame)
  }
  presence(room: string): unknown[] {
    return [...(this.rooms.get(room) ?? [])].map((s) => s.data)
  }
  /** Ends a session; `leave` runs unless the connection was refused by `join`. */
  async close(s: Session, runLeave = true): Promise<void> {
    if (s.closed) return
    s.closed = true
    this.sessions.delete(s.id)
    // Out of every room first, so `leave` sees the presence without this connection.
    for (const room of [...s.rooms]) this.leave(s, room)
    try {
      if (runLeave) await s.mod.leave?.(s.conn())
    } catch (e) {
      console.error('[fyrqo] channel leave:', e)
    }
  }
}

const hubs = new Map<string, Hub>()
let counter = 0

/** Opens a session: runs `join`; a thrown HTTP error refuses the connection. */
async function open(
  name: string,
  mod: ChannelModule,
  locals: Record<string, unknown>,
  url: URL,
  platform: Platform,
): Promise<Session | Response> {
  let hub = hubs.get(name)
  if (!hub) {
    hub = new Hub()
    hubs.set(name, hub)
  }
  const id =
    globalThis.crypto?.randomUUID?.() ?? `c${Date.now().toString(36)}${(counter++).toString(36)}`
  const s = new Session(id, hub, mod, locals, url, platform)
  hub.sessions.set(id, s)
  hub.join(s, `conn:${id}`)
  s.send({ t: 'hello', id })
  try {
    await mod.join?.(s.conn())
  } catch (e) {
    await hub.close(s, false)
    const p = isHttp(e) ? problemOf(e.status, e.message) : problemOf(500)
    if (!isHttp(e)) console.error(`[fyrqo] channel ${name} join:`, e)
    return new Response(JSON.stringify(p), {
      status: p.status,
      headers: { 'content-type': 'application/problem+json' },
    })
  }
  return s
}

/** A WebSocket-like socket a host hands over after an upgrade. */
export interface UpgradedSocket {
  send(text: string): void
  close(code?: number, reason?: string): void
  addEventListener(type: 'message', fn: (e: { data: unknown }) => void): void
  addEventListener(type: 'close', fn: () => void): void
}

/** Host hook: `platform.upgradeWebSocket(request)` (Bun, Deno, Node through @fyrqo/serve). */
export type UpgradeWebSocket = (request: Request) => { socket: UpgradedSocket; response: Response }

export interface ChannelRequest {
  name: string
  mod: ChannelModule
  request: Request
  url: URL
  locals: Record<string, unknown>
  /** `ctx.platform` of the request; handlers see it as `conn.platform`. */
  platform?: Platform | undefined
  upgrade?: UpgradeWebSocket | undefined
  options?: RealtimeOptions
  defaults: { heartbeat: number; maxMessageBytes: number; transports: readonly string[] }
}

const problemResponse = (status: number, detail: string): Response =>
  new Response(JSON.stringify(problemOf(status, detail)), {
    status,
    headers: { 'content-type': 'application/problem+json' },
  })

/** Serves one channel request: a WebSocket upgrade, an SSE stream, or a POSTed frame. */
export async function serveChannel(r: ChannelRequest): Promise<Response> {
  const transports = r.options?.transports ?? r.defaults.transports
  const max = r.options?.maxMessageBytes ?? r.defaults.maxMessageBytes
  const heartbeat = r.options?.heartbeat ?? r.defaults.heartbeat
  const method = r.request.method
  // A frame for an SSE session.
  if (method === 'POST') {
    const sid = r.url.searchParams.get('sid') ?? ''
    const s = hubs.get(r.name)?.sessions.get(sid)
    if (!s) return problemResponse(404, 'Unknown session')
    const text = await r.request.text()
    for (const line of text.split('\n')) if (line.trim()) s.receive(line, max)
    return new Response(null, { status: 204 })
  }
  if (method !== 'GET')
    return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, POST' } })
  const wantsWs = (r.request.headers.get('upgrade') ?? '').toLowerCase() === 'websocket'
  if (wantsWs) {
    if (!transports.includes('websocket')) return problemResponse(400, 'WebSocket is not offered')
    const pair = (
      globalThis as {
        WebSocketPair?: new () => Record<number, UpgradedSocket & { accept(): void }>
      }
    ).WebSocketPair
    if (!r.upgrade && !pair)
      return problemResponse(426, 'This host cannot upgrade to WebSocket; use SSE')
    const opened = await open(r.name, r.mod, r.locals, r.url, r.platform as Platform)
    if (opened instanceof Response) return opened
    const s = opened
    let socket: UpgradedSocket
    let response: Response
    if (r.upgrade) ({ socket, response } = r.upgrade(r.request))
    else {
      const p = new (pair as new () => Record<number, UpgradedSocket & { accept(): void }>)()
      const server = p[1] as UpgradedSocket & { accept(): void }
      server.accept()
      socket = server
      response = new Response(null, { status: 101, webSocket: p[0] } as ResponseInit)
    }
    socket.addEventListener('message', (e) =>
      s.receive(typeof e.data === 'string' ? e.data : '', max),
    )
    socket.addEventListener('close', () => void s.hub.close(s))
    s.attach((text) => socket.send(text))
    return response
  }
  if (!transports.includes('sse')) return problemResponse(400, 'SSE is not offered')
  const opened = await open(r.name, r.mod, r.locals, r.url, r.platform as Platform)
  if (opened instanceof Response) return opened
  const s = opened
  const enc = new TextEncoder()
  let timer: ReturnType<typeof setInterval> | undefined
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      s.attach((text) => {
        try {
          controller.enqueue(enc.encode(`data: ${text}\n\n`))
        } catch {
          // The client went away.
        }
      })
      timer = setInterval(() => {
        try {
          controller.enqueue(enc.encode(': ping\n\n'))
        } catch {
          clearInterval(timer)
        }
      }, heartbeat)
    },
    cancel() {
      clearInterval(timer)
      void s.hub.close(s)
    },
  })
  return new Response(body, {
    headers: {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      'x-accel-buffering': 'no',
    },
  })
}

/** Test helper: drops all hubs. */
export function resetChannels(): void {
  hubs.clear()
}

export type { ClientFrame }
