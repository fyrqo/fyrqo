/**
 * Channels on Cloudflare Workers (RFC 0003 §6): one Durable Object per room, its id from the
 * channel and room names, using the WebSocket hibernation API. A connection lives in the object
 * of the room it connected to (`connect(name, { room })`; none: the channel's own object), where
 * rooms, presence and `to()` work as on any host. `to(room)` also reaches that room's object,
 * and `broadcast` fans out to every room object of the channel. Each connection's state is kept
 * as a socket attachment, so an object that hibernated rebuilds its hub when it wakes.
 *
 * Web-standard code only: the Durable Object types are declared here, not imported.
 */

import { CHANNEL_LOCALS_HEADER, CHANNEL_VISITOR_HEADER } from '#config/defaults'
import type { RealtimeOptions } from '#spec'
import { comparison } from './check.ts'
import type { Visitor } from './limits.ts'
import { CHANNEL_PREFIX, PING, PONG, problemOf, type ServerFrame } from './protocol.ts'
import {
  type ChannelModule,
  Hub,
  problemResponse,
  REFUSED,
  type Relay,
  receiveOr,
  type Session,
  serveChannel,
  type UpgradedSocket,
} from './server.ts'

/** `ctx.locals` of the request that opened a channel, from the fetch Worker (it ran the hooks). */
export const LOCALS_HEADER = CHANNEL_LOCALS_HEADER

/** Cloudflare's limit for one WebSocket's attachment (`serializeAttachment`). */
export const ATTACHMENT_MAX_BYTES = 16 * 1024

/** Messages between room objects (`to(room)`, `broadcast`, the room index). */
const INTERNAL_URL = 'https://fyrqo.internal/_fyrqo/channels'

interface Stub {
  fetch(request: Request): Promise<Response>
}
/** The `FYRQO_CHANNELS` binding: a Durable Object namespace. */
export interface ChannelsNamespace {
  idFromName(name: string): unknown
  get(id: unknown): Stub
}
/** A hibernatable WebSocket (the server end). */
interface HibernatingSocket extends UpgradedSocket {
  serializeAttachment(value: unknown): void
  deserializeAttachment(): unknown
}
/** The parts of `DurableObjectState` channels use. */
export interface ChannelsState {
  acceptWebSocket(socket: unknown, tags?: string[]): void
  getWebSockets(tag?: string): HibernatingSocket[]
  waitUntil(promise: Promise<unknown>): void
  setWebSocketAutoResponse?(pair: unknown): void
  storage: {
    get<T>(key: string): Promise<T | undefined>
    put(key: string, value: unknown): Promise<void>
  }
}

/** `WebSocketRequestResponsePair`: a message that the host answers by itself. */
type AutoResponse = new (request: string, response: string) => unknown

/** What each socket keeps across hibernation. */
interface Attachment {
  id: string
  channel: string
  room: string
  rooms: string[]
  data: unknown
  locals: Record<string, unknown>
  url: string
  /** Only where the channel has limits. */
  visitor?: Visitor
}

type Internal =
  | { op: 'room'; channel: string; room: string; frame: ServerFrame }
  | { op: 'all'; channel: string; from: string; frame: ServerFrame }
  | { op: 'local-all'; channel: string; frame: ServerFrame }
  | { op: 'register' | 'unregister'; channel: string; room: string }

/** The object of a channel's room (`''`: the channel's own object, which also indexes the rooms). */
export const roomObjectName = (channel: string, room: string): string =>
  JSON.stringify([channel, room])

const isNamespace = (v: unknown): v is ChannelsNamespace =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as ChannelsNamespace).idFromName === 'function' &&
  typeof (v as ChannelsNamespace).get === 'function'

/** The channels namespace in `env`, if the Worker has one. */
export function channelsNamespace(env: unknown, binding: string): ChannelsNamespace | undefined {
  const ns = (env as Record<string, unknown> | undefined)?.[binding]
  return isNamespace(ns) ? ns : undefined
}

/**
 * JSON with every character outside printable ASCII written as a `\uXXXX` escape, so it fits in a header
 * (`{ user: '李雷' }` made `Headers.set` throw). `JSON.parse` reads it back unchanged; outside strings JSON has no such
 * characters. The Rust worker writes the same (`ascii_json`).
 */
export const asciiJson = (json: string): string =>
  json.replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)

/**
 * Sends a channel request to its room's object, with `ctx.locals` from the hooks, and whom its limits
 * count. The headers are always replaced, so a client can never set them.
 */
export function forwardChannel(
  ns: ChannelsNamespace,
  name: string,
  request: Request,
  url: URL,
  locals: Record<string, unknown>,
  visitor?: Visitor,
): Promise<Response> {
  let json: string
  try {
    json = JSON.stringify(locals)
  } catch (e) {
    console.error(
      `[fyrqo] channel ${name}: ctx.locals must be JSON on Cloudflare (it crosses into the Durable Object):`,
      e,
    )
    return Promise.resolve(problemResponse(500, 'Channel locals are not serializable'))
  }
  const headers = new Headers(request.headers)
  headers.set(LOCALS_HEADER, asciiJson(json))
  if (visitor) headers.set(CHANNEL_VISITOR_HEADER, asciiJson(JSON.stringify(visitor)))
  else headers.delete(CHANNEL_VISITOR_HEADER)
  const room = url.searchParams.get('room') ?? ''
  const stub = ns.get(ns.idFromName(roomObjectName(name, room)))
  // A copy: the response of a stub has immutable headers, and the handler adds its own.
  return stub.fetch(new Request(request, { headers })).then(
    (r) =>
      new Response(r.status === 101 ? null : r.body, {
        status: r.status,
        statusText: r.statusText,
        headers: r.headers,
        ...('webSocket' in r && r.webSocket ? { webSocket: r.webSocket } : {}),
      } as ResponseInit),
  )
}

const internal = (stub: Stub, message: Internal): Promise<Response> =>
  stub.fetch(
    new Request(INTERNAL_URL, {
      method: 'POST',
      body: JSON.stringify(message),
      headers: { 'content-type': 'application/json' },
    }),
  )

/** Sends to one room's object. A room nobody hears from is said in the log, and stops nobody. */
export const tellRoom = (ns: ChannelsNamespace, room: string, message: Internal): Promise<void> =>
  internal(ns.get(ns.idFromName(roomObjectName(message.channel, room))), message).then(
    () => {},
    (e: unknown) => console.error('[fyrqo] channel relay:', e),
  )

/** Options of the generated class. */
export interface ChannelsObjectOptions {
  /** The binding name of the namespace (for `to()` and `broadcast` across rooms). */
  binding: string
  realtime?: RealtimeOptions | undefined
  /** Compares replies and events with the contract (`api.validateResponses`). */
  check?: boolean
  defaults: { heartbeat: number; maxMessageBytes: number; transports: readonly string[] }
}

/** A Durable Object class serving the app's channels (the Worker exports it as `FyrqoChannels`). */
export function channelsObject(
  channels: Record<string, ChannelModule>,
  options: ChannelsObjectOptions,
): new (
  state: ChannelsState,
  env: Record<string, unknown>,
) => {
  fetch(request: Request): Promise<Response>
  webSocketMessage(ws: HibernatingSocket, message: string | ArrayBuffer): Promise<void>
  webSocketClose(ws: HibernatingSocket, code: number, reason: string): Promise<void>
  webSocketError(ws: HibernatingSocket): Promise<void>
} {
  const max = options.realtime?.maxMessageBytes ?? options.defaults.maxMessageBytes
  return class FyrqoChannels {
    private hub: Hub | null = null
    private channel = ''
    private room = ''
    constructor(
      private readonly state: ChannelsState,
      private readonly env: Record<string, unknown>,
    ) {
      // Woken from hibernation: the hub comes back from the sockets' attachments.
      for (const ws of state.getWebSockets()) this.restore(ws)
      // The clients ping all the time. The host answers them, and the object sleeps on.
      const Pair: AutoResponse | undefined = Reflect.get(globalThis, 'WebSocketRequestResponsePair')
      if (Pair) state.setWebSocketAutoResponse?.(new Pair(PING, PONG))
    }

    /** What the Worker passes as `ctx.platform`: its bindings, `waitUntil`, and the request's `cf`. */
    private platform(cf?: unknown): {
      env: Record<string, unknown>
      ctx: { waitUntil(p: Promise<unknown>): void; passThroughOnException(): void }
      cf?: unknown
    } {
      const state = this.state
      return {
        env: this.env,
        ctx: {
          waitUntil: (p: Promise<unknown>) => state.waitUntil(p),
          passThroughOnException() {},
        },
        ...(cf ? { cf } : {}),
      }
    }

    private ns(): ChannelsNamespace | undefined {
      return channelsNamespace(this.env, options.binding)
    }

    private send(room: string, message: Internal): void {
      const ns = this.ns()
      if (ns) this.state.waitUntil(tellRoom(ns, room, message))
    }

    private hubFor(channel: string, room: string): Hub {
      if (this.hub) return this.hub
      this.channel = channel
      this.room = room
      const relay: Relay = {
        empty: () => {
          if (room) this.send('', { op: 'unregister', channel, room })
        },
        room: (target, frame) => {
          // The room's own object has its members; this object delivered to its own already.
          if (target !== this.room) this.send(target, { op: 'room', channel, room: target, frame })
          return undefined
        },
        all: (frame) => {
          if (this.room === '') void this.fanOut(frame, '')
          else this.send('', { op: 'all', channel, from: this.room, frame })
          return undefined
        },
      }
      this.hub = new Hub(relay)
      return this.hub
    }

    /** The index (the channel's own object): every room object but `from` gets the frame. */
    private async fanOut(frame: ServerFrame, from: string): Promise<void> {
      const rooms = (await this.state.storage.get<string[]>('rooms')) ?? []
      for (const room of rooms)
        if (room !== from) this.send(room, { op: 'local-all', channel: this.channel, frame })
    }

    /** The session has its socket, and keeps what it must know after hibernation with it. */
    private bind(s: Session, ws: HibernatingSocket): void {
      s.hangUp = () => {
        this.forget(ws)
        ws.close(1008, REFUSED)
      }
      s.afterFrame = () => this.save(s, ws)
      s.attach((text) => ws.send(text))
    }

    /** The connection is over: the socket's last events don't bring it back. */
    private forget(ws: HibernatingSocket): void {
      ws.serializeAttachment(null)
    }

    private save(s: Session, ws: HibernatingSocket): void {
      if (s.closed) return
      const attachment: Attachment = {
        id: s.id,
        channel: this.channel,
        room: this.room,
        rooms: [...s.rooms],
        data: s.data,
        locals: s.locals,
        url: s.url.href,
        ...(s.options.visitor ? { visitor: s.options.visitor } : {}),
      }
      let json: string
      try {
        json = JSON.stringify(attachment)
      } catch {
        s.fail(problemOf(500, 'Connection data is not serializable'))
        return
      }
      if (new TextEncoder().encode(json).byteLength > ATTACHMENT_MAX_BYTES) {
        // Kept in memory until the object hibernates; past that, the last state that fit.
        s.fail(
          problemOf(413, `Connection state over ${ATTACHMENT_MAX_BYTES} bytes (rooms and data)`),
        )
        return
      }
      ws.serializeAttachment(attachment)
    }

    private restore(ws: HibernatingSocket): Session | undefined {
      const a = ws.deserializeAttachment() as Attachment | null
      const mod = a && Object.hasOwn(channels, a.channel) ? channels[a.channel] : undefined
      if (!a || !mod) return undefined
      const hub = this.hubFor(a.channel, a.room)
      const existing = hub.sessions.get(a.id)
      if (existing) return existing
      const s = hub.restore(a.id, mod, a.locals, new URL(a.url), this.platform(), a.data, a.rooms, {
        maxQueued: options.realtime?.maxQueuedBytes,
        comparison: comparison(options.check, a.channel, mod.contract),
        visitor: a.visitor,
        keep: (work) => this.state.waitUntil(work),
      })
      this.bind(s, ws)
      return s
    }

    async fetch(request: Request): Promise<Response> {
      const url = new URL(request.url)
      if (request.method === 'POST' && url.href === INTERNAL_URL)
        return this.internal((await request.json()) as Internal)
      const name = decodeURIComponent(url.pathname.slice(CHANNEL_PREFIX.length))
      const mod = Object.hasOwn(channels, name) ? channels[name] : undefined
      if (!url.pathname.startsWith(CHANNEL_PREFIX) || !mod)
        return problemResponse(404, 'Unknown channel')
      const room = url.searchParams.get('room') ?? ''
      const hub = this.hubFor(name, room)
      let locals: Record<string, unknown> = {}
      let visitor: Visitor | undefined
      try {
        locals = JSON.parse(request.headers.get(LOCALS_HEADER) ?? '{}') as Record<string, unknown>
        const counted = request.headers.get(CHANNEL_VISITOR_HEADER)
        if (counted) visitor = JSON.parse(counted)
      } catch {
        // Not from the fetch Worker: no locals.
      }
      const response = await serveChannel({
        name,
        mod,
        request,
        url,
        locals,
        visitor,
        platform: this.platform((request as { cf?: unknown }).cf),
        waitUntil: (task) => this.state.waitUntil(task),
        hub,
        hibernate: (socket, s) => {
          const ws = socket as HibernatingSocket
          this.state.acceptWebSocket(ws)
          this.bind(s, ws)
          this.save(s, ws)
        },
        ...(options.realtime ? { options: options.realtime } : {}),
        check: options.check ?? false,
        defaults: options.defaults,
      })
      if (room !== '' && (response.status === 101 || response.status === 200))
        this.send('', { op: 'register', channel: name, room })
      return response
    }

    private async internal(m: Internal): Promise<Response> {
      if (m.op === 'register' || m.op === 'unregister') {
        this.channel = m.channel
        const rooms = new Set((await this.state.storage.get<string[]>('rooms')) ?? [])
        const had = rooms.has(m.room)
        if (m.op === 'register') rooms.add(m.room)
        else rooms.delete(m.room)
        if (had !== rooms.has(m.room)) await this.state.storage.put('rooms', [...rooms])
        return new Response(null, { status: 204 })
      }
      if (!this.hub && m.op !== 'all') return new Response(null, { status: 204 })
      const hub = this.hubFor(m.channel, this.room)
      if (m.op === 'room') hub.toRoom(m.room, m.frame, false)
      else if (m.op === 'local-all') hub.toAll(m.frame, false)
      else if (m.op === 'all') {
        hub.toAll(m.frame, false)
        await this.fanOut(m.frame, m.from)
      }
      return new Response(null, { status: 204 })
    }

    private session(ws: HibernatingSocket): Session | undefined {
      const a = ws.deserializeAttachment() as Attachment | null
      return (a && this.hub?.sessions.get(a.id)) || this.restore(ws)
    }

    async webSocketMessage(ws: HibernatingSocket, message: string | ArrayBuffer): Promise<void> {
      const s = this.session(ws)
      if (!s) return
      const close = (code: number, reason: string): void => {
        this.forget(ws)
        ws.close(code, reason)
      }
      await receiveOr(close, s, message, max)
    }

    async webSocketClose(ws: HibernatingSocket, code: number, reason: string): Promise<void> {
      const s = this.session(ws)
      if (s) await s.left()
      try {
        // 1005 says that the client gave no code. No answer may have it.
        if (code === 1005) ws.close()
        else ws.close(code, reason)
      } catch {
        // Already closed.
      }
    }

    async webSocketError(ws: HibernatingSocket): Promise<void> {
      await this.webSocketClose(ws, 1011, 'error')
    }
  }
}
