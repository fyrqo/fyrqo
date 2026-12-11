/**
 * Channels on the TS runtime: `src/channels/<name>.ts` modules served at `/_fyrqo/ch/<name>`
 * over WebSocket, or Server-Sent Events plus POST where WebSockets aren't available. Rooms,
 * broadcast and presence live in an in-memory hub per process.
 */

import { CHANNEL_TOKEN_BYTES, REALTIME_MAX_QUEUED_BYTES } from '#config/defaults'
import { validate } from '#openapi'
import type { Platform } from '#router'
import type { RealtimeOptions } from '#spec'
import type { Contract } from './channel.ts'
import {
  CHANNEL_TOKEN_HEADER,
  type ClientFrame,
  type Problem,
  parseFrame,
  problemOf,
  type ServerFrame,
} from './protocol.ts'

/** What a channel handler receives: this connection, its rooms, and the request it came from. */
export interface Conn {
  /**
   * Unique per connection. Every connection is also in the room `conn:<id>`. Not a secret: it may
   * be shown to others (the SSE transport authorizes its POSTs with a separate token).
   */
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

export type { RealtimeOptions } from '#spec'

type HttpLike = { status: number; message: string }
const isHttp = (e: unknown): e is HttpLike =>
  !!e &&
  typeof e === 'object' &&
  typeof (e as HttpLike).status === 'number' &&
  typeof (e as HttpLike).message === 'string'

/** @internal One connection. Exported for the Durable Object host (`./cloudflare.ts`). */
export class Session {
  readonly rooms = new Set<string>()
  data: unknown = null
  private buffer: string[] | null = []
  private sink: ((text: string) => void) | null = null
  private queue: Promise<void> = Promise.resolve()
  closed = false
  /** SSE sessions: the secret their POSTs must carry, sent only to this client in `hello`. */
  token: string | null = null
  /** Runs after each frame is handled (the Durable Object host saves the connection's state). */
  afterFrame: (() => void) | null = null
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
  receive(text: string, max: number): Promise<void> {
    this.queue = this.queue.then(async () => {
      await this.handle(text, max)
      this.afterFrame?.()
    })
    return this.queue
  }

  /** Sends an error frame. */
  fail(problem: Problem, id?: number): void {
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

/**
 * Where a hub's messages go beyond its own connections: on Cloudflare, each room is a Durable
 * Object, so `to(room)` and `broadcast` also reach the other rooms' objects.
 */
export interface Relay {
  room(room: string, frame: ServerFrame): void
  all(frame: ServerFrame): void
}

/** Connections, rooms and presence of one channel (one Durable Object on Cloudflare). */
export class Hub {
  readonly sessions = new Map<string, Session>()
  private rooms = new Map<string, Set<Session>>()
  constructor(readonly relay: Relay | null = null) {}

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
  /** Sends to the room's connections here; `relayed` is false when the frame came from a relay. */
  toRoom(room: string, frame: ServerFrame, relayed = true): void {
    for (const s of this.rooms.get(room) ?? []) s.send(frame)
    if (relayed && !room.startsWith('conn:')) this.relay?.room(room, frame)
  }
  toAll(frame: ServerFrame, relayed = true): void {
    for (const s of this.sessions.values()) s.send(frame)
    if (relayed) this.relay?.all(frame)
  }
  presence(room: string): unknown[] {
    return [...(this.rooms.get(room) ?? [])].map((s) => s.data)
  }
  /** A connection back from hibernation (Cloudflare): its rooms and data, without running `join`. */
  restore(
    id: string,
    mod: ChannelModule,
    locals: Record<string, unknown>,
    url: URL,
    platform: Platform,
    data: unknown,
    rooms: string[],
  ): Session {
    const s = new Session(id, this, mod, locals, url, platform)
    s.data = data
    this.sessions.set(id, s)
    for (const room of rooms) this.join(s, room)
    return s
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

/** Hex of `bytes` bytes from the platform's CSPRNG. */
function randomHex(bytes: number): string {
  let out = ''
  for (const b of crypto.getRandomValues(new Uint8Array(bytes)))
    out += b.toString(16).padStart(2, '0')
  return out
}

/** Compares two strings in time that depends only on their lengths. */
function sameSecret(a: string, b: string): boolean {
  let diff = a.length ^ b.length
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1))
  return diff === 0
}

/** The room a connection asked for (`connect(name, { room })`), joined before `join` runs. */
export const ROOM_PARAM = 'room'

/**
 * @internal Opens a session: joins `conn:<id>` and the requested room, then runs `join`; a thrown
 * HTTP error refuses the connection. `sse`: the session gets a token for its POSTs.
 */
export async function open(
  name: string,
  mod: ChannelModule,
  locals: Record<string, unknown>,
  url: URL,
  platform: Platform,
  hub: Hub = hubFor(name),
  sse = false,
): Promise<Session | Response> {
  const id = crypto.randomUUID()
  const s = new Session(id, hub, mod, locals, url, platform)
  if (sse) s.token = randomHex(CHANNEL_TOKEN_BYTES)
  hub.sessions.set(id, s)
  hub.join(s, `conn:${id}`)
  const room = url.searchParams.get(ROOM_PARAM)
  if (room && !room.startsWith('conn:')) hub.join(s, room)
  s.send(s.token ? { t: 'hello', id, token: s.token } : { t: 'hello', id })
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

function hubFor(name: string): Hub {
  let hub = hubs.get(name)
  if (!hub) {
    hub = new Hub()
    hubs.set(name, hub)
  }
  return hub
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
  /** The hub to use instead of this process's one for the channel (a Durable Object's). */
  hub?: Hub
  /**
   * Takes the server end of a `WebSocketPair` instead of `accept()` and listeners: the Durable
   * Object host accepts it for hibernation and delivers its messages itself.
   */
  hibernate?: (socket: UpgradedSocket, session: Session) => void
  options?: RealtimeOptions
  defaults: { heartbeat: number; maxMessageBytes: number; transports: readonly string[] }
}

/** @internal */
export const problemResponse = (status: number, detail: string): Response =>
  new Response(JSON.stringify(problemOf(status, detail)), {
    status,
    headers: { 'content-type': 'application/problem+json' },
  })

/** Serves one channel request: a WebSocket upgrade, an SSE stream, or a POSTed frame. */
export async function serveChannel(r: ChannelRequest): Promise<Response> {
  const transports = r.options?.transports ?? r.defaults.transports
  const max = r.options?.maxMessageBytes ?? r.defaults.maxMessageBytes
  const heartbeat = r.options?.heartbeat ?? r.defaults.heartbeat
  const maxQueued = r.options?.maxQueuedBytes ?? REALTIME_MAX_QUEUED_BYTES
  const method = r.request.method
  // A frame for an SSE session, from the client that opened it: the session's id is no secret
  // (handlers may share `conn.id`), its token is (only that client got it, in `hello`).
  if (method === 'POST') {
    if (!transports.includes('sse')) return problemResponse(400, 'SSE is not offered')
    const sid = r.url.searchParams.get('sid') ?? ''
    const s = (r.hub ?? hubs.get(r.name))?.sessions.get(sid)
    const token = r.request.headers.get(CHANNEL_TOKEN_HEADER) ?? ''
    if (!s?.token || !sameSecret(token, s.token)) return problemResponse(404, 'Unknown session')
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
    const opened = await open(r.name, r.mod, r.locals, r.url, r.platform as Platform, r.hub)
    if (opened instanceof Response) return opened
    const s = opened
    if (pair && r.hibernate) {
      const p = new (pair as new () => Record<number, UpgradedSocket & { accept(): void }>)()
      r.hibernate(p[1] as UpgradedSocket, s)
      return new Response(null, { status: 101, webSocket: p[0] } as ResponseInit)
    }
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
    s.attach((text) => {
      // A client that can't keep up (hosts that report what's still unsent): disconnected, not
      // buffered without end. It reconnects.
      const behind = 'bufferedAmount' in socket ? socket.bufferedAmount : undefined
      if (typeof behind === 'number' && behind > maxQueued) {
        socket.close(1013, 'Too far behind')
        return
      }
      socket.send(text)
    })
    return response
  }
  if (!transports.includes('sse')) return problemResponse(400, 'SSE is not offered')
  const opened = await open(r.name, r.mod, r.locals, r.url, r.platform as Platform, r.hub, true)
  if (opened instanceof Response) return opened
  const s = opened
  const enc = new TextEncoder()
  let timer: ReturnType<typeof setInterval> | undefined
  const body = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        const push = (chunk: Uint8Array): void => {
          try {
            controller.enqueue(chunk)
            // A client that can't keep up: disconnected, not buffered without end. It reconnects.
            if ((controller.desiredSize ?? 0) < 0) {
              clearInterval(timer)
              controller.error(new Error('realtime: client too far behind'))
              void s.hub.close(s)
            }
          } catch {
            // The client went away.
            clearInterval(timer)
          }
        }
        s.attach((text) => push(enc.encode(`data: ${text}\n\n`)))
        timer = setInterval(() => push(enc.encode(': ping\n\n')), heartbeat)
      },
      cancel() {
        clearInterval(timer)
        void s.hub.close(s)
      },
    },
    { highWaterMark: maxQueued, size: (chunk) => chunk?.byteLength ?? 0 },
  )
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
