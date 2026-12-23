/**
 * Channels on the TS runtime: `src/channels/<name>.ts` modules served at `/_fyrqo/ch/<name>`
 * over WebSocket, or Server-Sent Events plus POST where WebSockets aren't available. Rooms,
 * broadcast and presence live in an in-memory hub per process; with `drivers.pubsub`, rooms and
 * broadcasts reach the hubs of the other instances too (`./relay.ts`).
 */

import {
  CHANNEL_TOKEN_BYTES,
  REALTIME_CLOSE_TIMEOUT,
  REALTIME_MAX_QUEUED_BYTES,
  REALTIME_MESSAGE_COST,
} from '#config/defaults'
import { problemJson } from '#config/http'
import { SharedRun, shared } from '#config/shared-run'
import { randomHex, sameSecret } from '#config/text'
import type { PubSub } from '#data'
import { resolveSchema } from '#openapi'
import type { Before, Platform } from '#router'
import { dataOf, unlessError } from '#router/answers'
import type { RealtimeOptions } from '#spec'
import { type Contract, type Given, isReserved, type Sent, type ServerEvents } from './channel.ts'
import { type Comparison, comparison } from './check.ts'
import {
  CHANNEL_TOKEN_HEADER,
  type ClientFrame,
  PING,
  PONG,
  type Problem,
  parseFrame,
  problemOf,
  type ServerFrame,
  webTransportHost,
} from './protocol.ts'
import { pubsubRelay } from './relay.ts'
import { Room, type Way } from './way.ts'

/**
 * What a channel handler receives: this connection, its rooms, and the request it came from. `Conn<typeof contract>`
 * sends the contract's `server` events only, with their data.
 */
export interface Conn<T = Contract> {
  /**
   * Unique per connection. Every connection is also in the room `conn:<id>`. Not a secret: it may
   * be shown to others (the SSE transport authorizes its POSTs with a separate token).
   */
  readonly id: string
  /** `ctx.locals` from hooks: `src/hooks.ts`'s `before` and the channel's own run before it connects. */
  readonly locals: Record<string, unknown>
  /** Route-like params: `{ name }` of the channel. */
  readonly url: URL
  /** The host's bindings for the request that opened this connection (`ctx.platform`). */
  readonly platform: Platform
  /** This connection's presence data (`set()` it; others see it in `presence()`). */
  readonly data: unknown
  /** Sends an event to this connection. */
  emit<K extends keyof ServerEvents<T> & string>(
    event: K,
    ...data: Sent<Given<ServerEvents<T>[K]>>
  ): void
  join(room: string): void
  leave(room: string): void
  /** Sends to everyone in a room (this connection too, if it is in it). */
  to(room: string): Pick<Conn<T>, 'emit'>
  /** Sends to every connection of this channel. */
  broadcast<K extends keyof ServerEvents<T> & string>(
    event: K,
    ...data: Sent<Given<ServerEvents<T>[K]>>
  ): void
  /** Presence data of a room's members, in join order. */
  presence(room: string): unknown[]
  set(data: unknown): void
}

export interface ChannelModule {
  contract?: Contract
  /**
   * Run when a connection opens, after `src/hooks.ts`'s `before` (RFC 0019 §6): one can refuse it (a `Response` or
   * `error(…)`, thrown or returned) or add to `locals`.
   */
  before?: readonly Before[]
  /** Runs once the hooks let a connection through: a `Response` or `error(…)`, thrown or returned, still refuses it. */
  join?: (conn: Conn) => unknown
  /**
   * Runs once for each connection that `join` let in, after the last of its messages. Also when the visitor left while
   * `join` ran.
   */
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

/** Hears of an unexpected error in the channel's function `name`. */
export type ChannelReport = (error: unknown, name: string) => void

/** What a session is opened with. */
export interface SessionOptions {
  /** Bytes that may wait for the client, and for the handlers. */
  maxQueued?: number | undefined
  report?: ChannelReport | undefined
  comparison?: Comparison | undefined
}

/** @internal One connection. Exported for the Durable Object host (`./cloudflare.ts`). */
export class Session {
  readonly rooms = new Set<string>()
  data: unknown = null
  /** Its `join` runs: `leave` waits for the end of that. */
  joining = false
  private readonly maxQueued: number
  private buffer: string[] | null = []
  private bytes = 0
  private sink: ((text: string) => void) | null = null
  private readonly room: Room
  /** Received messages whose turn has not come, oldest first, and how much of `maxQueued` they take. */
  private inbox: string[] = []
  private waiting = 0
  private max = 0
  private work: SharedRun<void> | undefined
  closed = false
  /** SSE sessions: the secret their POSTs must carry, sent only to this client in `hello`. */
  token: string | null = null
  /** Runs after each frame is handled (the Durable Object host saves the connection's state). */
  afterFrame: (() => void) | null = null
  /** Ends the connection from here, as its transport does that. */
  hangUp: (() => void) | null = null
  readonly platform: Platform
  constructor(
    readonly id: string,
    readonly hub: Hub,
    readonly mod: ChannelModule,
    readonly locals: Record<string, unknown>,
    readonly url: URL,
    platform: unknown,
    private readonly options: SessionOptions = {},
  ) {
    // Whatever the host passed (or nothing): its shape is the app's generated `Platform`, which Fyrqo can't see.
    // The one place a channel says so, as the request handler does for `ctx.platform`.
    this.platform = platform as Platform
    this.maxQueued = options.maxQueued ?? REALTIME_MAX_QUEUED_BYTES
    this.room = new Room(this.maxQueued / 2)
  }

  send(frame: ServerFrame): void {
    this.write(JSON.stringify(frame))
  }

  /** Sends a frame already written as JSON text (one relayed from another instance). */
  write(text: string): void {
    if (this.closed) return
    if (!this.buffer) this.sink?.(text)
    // What waits is limited, not one frame: a large one may be all that a room holds.
    else if (this.bytes > this.maxQueued) this.behind()
    else {
      this.bytes += new TextEncoder().encode(text).byteLength
      this.buffer.push(text)
    }
  }

  /** The client doesn't keep up: disconnected, not buffered without end. It reconnects. */
  behind(): void {
    if (!this.hub.warned)
      console.warn(
        `[fyrqo] channel ${this.url.pathname}: a client was disconnected because more than ${this.maxQueued} bytes waited for it (\`realtime.maxQueuedBytes\`). This is said once.`,
      )
    this.hub.warned = true
    void this.hub.close(this)
  }

  /** Logs an unexpected error in the channel's function `name`, and tells the app where the host can. */
  report(error: unknown, name: string): void {
    if (this.options.report) this.options.report(error, name)
    else console.error(`[fyrqo] channel ${this.url.pathname} ${name} (${this.id}):`, error)
  }

  attach(sink: (text: string) => void, way?: Way): void {
    this.sink = sink
    this.room.begin(way)
    for (const text of this.buffer ?? []) {
      if (this.closed) break
      sink(text)
    }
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
      emit: (e, d) => s.send(s.event(e, d)),
      join: (room) => s.hub.join(s, room),
      leave: (room) => s.hub.leave(s, room),
      to: (room) => ({ emit: (e, d) => s.hub.toRoom(room, s.event(e, d)) }),
      broadcast: (e, d) => s.hub.toAll(s.event(e, d)),
      presence: (room) => s.hub.presence(room),
      set: (data) => {
        s.data = data ?? null
      },
    }
  }

  private event(e: string, d: unknown): ServerFrame {
    this.options.comparison?.event(e, d)
    return { t: 'emit', e, d: d ?? null }
  }

  /**
   * Whether these messages may wait for the handler that runs. What waits is limited as what is sent is, or a client
   * could fill the memory; a message on its own always may.
   */
  takes(messages: readonly string[]): boolean {
    const cost = messages.reduce((sum, text) => sum + text.length + REALTIME_MESSAGE_COST, 0)
    return (
      this.waiting + cost <= this.maxQueued || (messages.length === 1 && this.inbox.length === 0)
    )
  }

  /**
   * Frames are handled one at a time, in order. Resolves once none waits. The request that brought one handles those
   * that come meanwhile too; when the host ends it, the request of the next one goes on.
   */
  receive(text: string, max: number): Promise<void> {
    this.max = max
    this.inbox.push(text)
    this.waiting += text.length + REALTIME_MESSAGE_COST
    return this.handled()
  }

  /** Resolves when no message waits, and none is worked on. */
  private handled(): Promise<void> {
    return shared(
      () => this.work,
      () => {
        this.work = new SharedRun(() => this.handleAll())
        return this.work
      },
    )
  }

  private async handleAll(): Promise<void> {
    for (;;) {
      while (this.inbox.length > 0 && this.room.full) await this.room.taken()
      const text = this.inbox.shift()
      if (text === undefined) break
      this.waiting -= text.length + REALTIME_MESSAGE_COST
      try {
        await this.handle(text)
        if (!this.closed) this.afterFrame?.()
      } catch (e) {
        console.error('[fyrqo] channel delivery:', e)
        // `Hub.close` would wait for this work.
        if (this.hub.remove(this)) await this.leave()
      }
    }
    this.work = undefined
  }

  /** Resolves when what waits is handled, or when one handler takes too long for the others. */
  async finish(): Promise<void> {
    for (let waiting = -1; this.work && waiting !== this.inbox.length; ) {
      waiting = this.inbox.length
      let late: ReturnType<typeof setTimeout> | undefined
      const timeout = new Promise<void>((resolve) => {
        late = setTimeout(resolve, REALTIME_CLOSE_TIMEOUT)
      })
      await Promise.race([this.handled(), timeout])
      clearTimeout(late)
    }
  }

  /**
   * The client has left. What it sent before that is handled first. A handler that takes too long holds nobody up, and
   * what waits behind it is let go.
   */
  async left(): Promise<void> {
    this.buffer = null
    this.sink = null
    this.room.end()
    await this.finish()
    if (this.inbox.length > 0)
      console.warn(
        `[fyrqo] channel ${this.url.pathname}: ${this.inbox.length} messages of a client that left were let go: the one before them takes more than ${REALTIME_CLOSE_TIMEOUT} ms.`,
      )
    if (this.hub.remove(this)) await this.leave()
  }

  /**
   * The server stops: what has come is handled, then the connection ends, and the client opens a new one to a server
   * that goes on.
   */
  async dismiss(): Promise<void> {
    await this.finish()
    // While `join` runs, `leave` follows that.
    const { joining } = this
    if (!this.hub.remove(this) || joining) return
    try {
      this.hangUp?.()
    } catch {
      // The client has left at the same moment.
    }
    await this.leave()
  }

  /** The connection is over: what still waits is let go, a handler that never ends or not. */
  end(): void {
    this.closed = true
    this.inbox = []
    this.waiting = 0
    this.room.end()
  }

  /** Runs the channel's `leave`. */
  async leave(): Promise<void> {
    try {
      unlessError(await this.mod.leave?.(this.conn()))
    } catch (e) {
      this.report(e, 'leave')
    }
  }

  /** Sends an error frame. */
  fail(problem: Problem, id?: number): void {
    this.send(id === undefined ? { t: 'error', problem } : { t: 'error', id, problem })
  }

  private async handle(text: string): Promise<void> {
    if (this.closed) return
    if (new TextEncoder().encode(text).byteLength > this.max)
      return this.fail(problemOf(413, 'Message too large'))
    const frame = parseFrame(text)
    if (!frame) return this.fail(problemOf(400, 'Invalid message'))
    if (frame.t === 'ping') return this.send({ t: 'pong' })
    const id = frame.t === 'rpc' ? frame.id : undefined
    const name = frame.t === 'rpc' ? frame.m : frame.e
    const contract = this.mod.contract
    const schemas = frame.t === 'rpc' ? contract?.rpc : contract?.client
    const fn = !isReserved(name) && Object.hasOwn(this.mod, name) ? this.mod[name] : undefined
    if ((contract && !(schemas && Object.hasOwn(schemas, name))) || typeof fn !== 'function')
      return this.fail(
        problemOf(404, `Unknown ${frame.t === 'rpc' ? 'call' : 'event'} "${name}"`),
        id,
      )
    try {
      let data: unknown = frame.d
      const schema = frame.t === 'rpc' ? contract?.rpc[name]?.input : contract?.client[name]
      if (schema) {
        // Resolved once per schema: a message no longer rebuilds its JSON Schema (RFC 0021).
        const { check, json, optional } = resolveSchema(schema)
        if (data === undefined && optional()) data = structuredClone(json?.default)
        else {
          // Data that was left out is `null` for a schema that asks for some.
          const r = await check(data ?? null, '', false)
          if (r.issues.length > 0) return this.fail(problemOf(400, 'Invalid message', r.issues), id)
          data = r.value
        }
      }
      const out = unlessError(await (fn as (c: Conn, d: unknown) => unknown)(this.conn(), data))
      if (frame.t !== 'rpc') return
      const reply: unknown = dataOf(out)
      const wrong = await this.options.comparison?.reply(name, reply)
      if (wrong) return this.fail(problemOf(500, wrong.detail, wrong.issues), id)
      this.send({ t: 'rpc', id: frame.id, d: reply ?? null })
    } catch (e) {
      if (isHttp(e)) return this.fail(problemOf(e.status, e.message), id)
      this.report(e, name)
      this.fail(problemOf(500), id)
    }
  }
}

/**
 * Where a hub's messages go beyond its own connections: on Cloudflare, each room is a Durable
 * Object, so `to(room)` and `broadcast` also reach the other rooms' objects; with `drivers.pubsub`,
 * the other instances.
 */
export interface Relay {
  empty?(): void
  room(room: string, frame: ServerFrame): void
  all(frame: ServerFrame): void
  /** Whether `to('conn:<id>')` for a connection this hub doesn't have goes through it too. */
  readonly conns?: boolean
}

/** Connections, rooms and presence of one channel (one Durable Object on Cloudflare). */
export class Hub {
  readonly sessions = new Map<string, Session>()
  /** Whether the log says already that clients are too slow. */
  warned = false
  private rooms = new Map<string, Set<Session>>()
  constructor(readonly relay: Relay | null = null) {}

  join(s: Session, room: string): void {
    if (s.closed || (room.startsWith('conn:') && room !== `conn:${s.id}`)) return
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
    const here = this.rooms.get(room)
    if (here) this.write(here, frame)
    // A connection's own room is relayed only to find it on another instance.
    const conn = room.startsWith('conn:')
    if (relayed && (!conn || (this.relay?.conns && !here))) this.relay?.room(room, frame)
  }
  /** A frame from another instance: to this hub's connections of `room`, or all of them (`null`). */
  deliver(room: string | null, text: string): void {
    const to = room === null ? this.sessions.values() : (this.rooms.get(room) ?? [])
    for (const s of to) s.write(text)
  }
  toAll(frame: ServerFrame, relayed = true): void {
    this.write(this.sessions.values(), frame)
    if (relayed) this.relay?.all(frame)
  }
  /** One text for all of them, however many there are. */
  private write(to: Iterable<Session>, frame: ServerFrame): void {
    const text = JSON.stringify(frame)
    for (const s of to) s.write(text)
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
    platform: unknown,
    data: unknown,
    rooms: string[],
    options?: SessionOptions,
  ): Session {
    const s = new Session(id, this, mod, locals, url, platform, options)
    s.data = data
    this.sessions.set(id, s)
    for (const room of rooms) this.join(s, room)
    return s
  }
  /** Takes a session out of the hub, without its `leave`. `false`: it was out. */
  remove(s: Session): boolean {
    if (s.closed) return false
    s.end()
    this.sessions.delete(s.id)
    for (const room of [...s.rooms]) this.leave(s, room)
    if (!this.sessions.size) this.relay?.empty?.()
    return true
  }
  /**
   * Ends a session at once: what waits is let go. It is out of every room when `leave` runs, so that sees the presence
   * without it, and a handler that works has finished.
   */
  async close(s: Session): Promise<void> {
    if (!this.remove(s) || s.joining) return
    await s.finish()
    await s.leave()
  }
}

const hubs = new Map<string, Hub>()
/** The pub/sub subscription of each channel's hub, by channel name. */
const subscriptions = new Map<string, () => void>()

/** Why a connection that sends faster than its handlers work is closed, or its POST refused. */
const TOO_MANY = 'Too many messages waiting'

/** The room a connection asked for (`connect(name, { room })`), never proof of membership. */
export const ROOM_PARAM = 'room'

interface OpenOptions extends SessionOptions {
  /** An SSE session, whose stream says something this often (ms). It gets a token for its POSTs. */
  heartbeat?: number | undefined
  /** The request's: aborted when the visitor leaves. */
  signal?: AbortSignal
}

const CLOSED = 'Connection closed before upgrade'

/**
 * @internal Opens a session: joins only `conn:<id>`, then runs `join`; an HTTP error or a
 * `Response` it throws or returns refuses the connection.
 */
export async function open(
  name: string,
  mod: ChannelModule,
  locals: Record<string, unknown>,
  url: URL,
  platform: unknown,
  hub: Hub = hubFor(name),
  options: OpenOptions = {},
): Promise<Session | Response> {
  const { heartbeat, signal } = options
  if (signal?.aborted) return problemResponse(503, CLOSED)
  const id = crypto.randomUUID()
  const s = new Session(id, hub, mod, locals, url, platform, options)
  if (heartbeat) s.token = randomHex(CHANNEL_TOKEN_BYTES)
  hub.sessions.set(id, s)
  hub.join(s, `conn:${id}`)
  s.send(s.token && heartbeat ? { t: 'hello', id, token: s.token, heartbeat } : { t: 'hello', id })
  s.joining = true
  // Nobody reaches a visitor who has left. `join` goes on, for it may have told the app of them already.
  const abort = () => void hub.close(s)
  signal?.addEventListener('abort', abort, { once: true })
  try {
    dataOf(unlessError(await mod.join?.(s.conn())))
  } catch (e) {
    hub.remove(s)
    if (e instanceof Response) return e
    if (!isHttp(e)) s.report(e, 'join')
    const p = isHttp(e) ? problemOf(e.status, e.message) : problemOf(500)
    return problemJson(p, p.status)
  } finally {
    s.joining = false
    signal?.removeEventListener('abort', abort)
  }
  if (!s.closed) return s
  await s.leave()
  return problemResponse(503, CLOSED)
}

/** A WebSocket's message gets its turn, or ends the connection when too many wait already. */
export async function receiveOr(
  close: (code: number, reason: string) => void,
  s: Session,
  data: unknown,
  max: number,
): Promise<void> {
  const text = typeof data === 'string' ? data : ''
  // Answered while a handler works, too: the client takes no answer for a connection that died.
  if (text === PING) return s.write(PONG)
  if (s.takes([text])) return s.receive(text, max)
  const left = s.hub.close(s)
  close(1008, TOO_MANY)
  await left
}

/** The process's hub of channel `name`, relayed through `pubsub` when the app has one. */
function hubFor(name: string, pubsub?: () => PubSub | undefined): Hub {
  const known = hubs.get(name)
  if (known) return known
  const ps = pubsub?.()
  let hub: Hub
  if (ps) {
    const made = pubsubRelay(ps, name, (room, text) => hub.deliver(room, text))
    hub = new Hub(made.relay)
    subscriptions.set(name, made.stop)
  } else hub = new Hub()
  hubs.set(name, hub)
  return hub
}

/** A WebSocket-like socket a host hands over after an upgrade. */
export interface UpgradedSocket extends Way {
  send(text: string): void
  close(code?: number, reason?: string): void
  addEventListener(type: 'message', fn: (e: { data: unknown }) => void): void
  addEventListener(type: 'close', fn: () => void): void
}

/** Host hook: `platform.upgradeWebSocket(request)` (Bun, Deno, Node through @fyrqo/serve). */
export type UpgradeWebSocket = (
  request: Request,
  options?: { maxMessageBytes?: number },
) => { socket: UpgradedSocket; response: Response }

export interface ChannelRequest {
  name: string
  mod: ChannelModule
  request: Request
  url: URL
  locals: Record<string, unknown>
  /** `ctx.platform` of the request (whatever the host passed); handlers see it as `conn.platform`. */
  platform?: unknown
  /** Keeps the channel's functions alive when their visitor has left, on a host that ends a request with that. */
  waitUntil?: (task: Promise<unknown>) => void
  /** Hears of the unexpected errors of the channel's functions. Default: the log. */
  report?: ChannelReport
  /** Compares replies and events with the contract (`api.validateResponses`). */
  check?: boolean
  upgrade?: UpgradeWebSocket | undefined
  /** The hub to use instead of this process's one for the channel (a Durable Object's). */
  hub?: Hub
  /** The app's broker (`drivers.pubsub`): the process's hub reaches the other instances through it. */
  pubsub?: () => PubSub | undefined
  /**
   * Takes the server end of a `WebSocketPair` in place of `upgrade`: the Durable Object host
   * accepts it for hibernation and delivers its messages itself.
   */
  hibernate?: (socket: UpgradedSocket, session: Session) => void
  options?: RealtimeOptions
  defaults: { heartbeat: number; maxMessageBytes: number; transports: readonly string[] }
}

/** @internal */
export const problemResponse = (status: number, detail: string): Response =>
  problemJson(problemOf(status, detail), status)

/** Opens the session a request asks for, in the hub it brings (a Durable Object's), else in the process's. */
function openFor(
  r: ChannelRequest,
  maxQueued: number,
  heartbeat?: number,
): Promise<Session | Response> {
  const { name, mod, locals, url, platform, report } = r
  const { signal } = r.request
  const hub = r.hub ?? hubFor(name, r.pubsub)
  const compared = comparison(r.check, name, mod.contract)
  const options = { maxQueued, heartbeat, report, comparison: compared, signal }
  const opening = open(name, mod, locals, url, platform, hub, options)
  r.waitUntil?.(opening)
  return opening
}

/** The client of `s` has left. */
function gone(r: ChannelRequest, s: Session): void {
  const left = s.left()
  r.waitUntil?.(left)
}

/** What makes the two ends of a WebSocket on Workers. */
const socketPair = () =>
  (globalThis as { WebSocketPair?: new () => { 0: unknown; 1: UpgradedSocket } }).WebSocketPair

/**
 * What gives a session its WebSocket: the room's Durable Object or the host, if one of them can. The isolate of a
 * Worker cannot: a socket belongs to the request that opened it there, and what another visitor sends fails on it.
 */
function socketFor(
  r: ChannelRequest,
  max: number,
  maxQueued: number,
): ((s: Session) => Response) | undefined {
  const { hibernate, upgrade } = r
  const Pair = hibernate && socketPair()
  if (Pair)
    return (s) => {
      const { 0: webSocket, 1: socket } = new Pair()
      hibernate(socket, s)
      return new Response(null, { status: 101, webSocket } as ResponseInit)
    }
  if (!upgrade) return undefined
  return (s) => {
    const { socket, response } = upgrade(r.request, { maxMessageBytes: max })
    const close = (code: number, reason: string): void => socket.close(code, reason)
    socket.addEventListener('message', (e) => void receiveOr(close, s, e.data, max))
    socket.addEventListener('close', () => gone(r, s))
    s.hangUp = () => socket.close(1001, 'Going away')
    s.attach((text) => {
      // Known on hosts that report what is still unsent.
      if ((socket.bufferedAmount ?? 0) > maxQueued) {
        s.behind()
        socket.close(1013, 'Too far behind')
        return
      }
      try {
        socket.send(text)
      } catch {
        gone(r, s)
        socket.close()
      }
    }, socket)
    return response
  }
}

async function upgradeChannel(
  r: ChannelRequest,
  max: number,
  maxQueued: number,
): Promise<Response> {
  const take = socketFor(r, max, maxQueued)
  if (!take) return problemResponse(426, 'This host cannot upgrade to WebSocket; use SSE')
  const s = await openFor(r, maxQueued)
  if (s instanceof Response) return s
  try {
    return take(s)
  } catch {
    await s.hub.close(s)
    return problemResponse(400, 'WebSocket upgrade failed')
  }
}

/** Serves one channel request: a WebTransport stream, a WebSocket upgrade, an SSE stream, or a POSTed frame. */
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
    const lines = (await r.request.text()).split('\n').filter((line) => line.trim())
    if (!s.takes(lines)) return problemResponse(429, TOO_MANY)
    const work = Promise.all(lines.map((line) => s.receive(line, max)))
    r.waitUntil?.(work)
    return new Response(null, { status: 204 })
  }
  if (method !== 'GET')
    return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, POST' } })
  if (r.platform && typeof r.platform === 'object' && webTransportHost in r.platform) {
    if (!transports.includes('webtransport'))
      return problemResponse(400, 'WebTransport is not offered')
    const attach = r.platform[webTransportHost]
    if (typeof attach !== 'function') return problemResponse(400, 'Invalid WebTransport host')
    const opened = await openFor(r, maxQueued)
    if (opened instanceof Response) return opened
    try {
      attach(opened, max, maxQueued)
    } catch (e) {
      await opened.hub.close(opened)
      throw e
    }
    return new Response(null, { status: 204 })
  }
  const wantsWs = (r.request.headers.get('upgrade') ?? '').toLowerCase() === 'websocket'
  if (wantsWs) {
    if (!transports.includes('websocket')) return problemResponse(400, 'WebSocket is not offered')
    return upgradeChannel(r, max, maxQueued)
  }
  if (!transports.includes('sse')) return problemResponse(400, 'SSE is not offered')
  const opened = await openFor(r, maxQueued, heartbeat)
  if (opened instanceof Response) return opened
  const s = opened
  const enc = new TextEncoder()
  let timer: ReturnType<typeof setInterval> | undefined
  let drained: (() => void) | undefined
  // On Workers, outside a Durable Object, each POST is a request of its own. The host may end it before the client has
  // taken anything, so its messages don't wait for that.
  const waits = r.hub !== undefined || !socketPair()
  const body = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        s.hangUp = () => {
          clearInterval(timer)
          controller.close()
        }
        const push = (chunk: Uint8Array): void => {
          if ((controller.desiredSize ?? 0) < 0) {
            clearInterval(timer)
            controller.error(new Error('realtime: client too far behind'))
            s.behind()
            return
          }
          try {
            controller.enqueue(chunk)
          } catch {
            // The client went away.
            clearInterval(timer)
          }
        }
        const way: Way = {
          get bufferedAmount() {
            return maxQueued - (controller.desiredSize ?? maxQueued)
          },
          drained(fn) {
            drained = fn
          },
        }
        s.attach((text) => push(enc.encode(`data: ${text}\n\n`)), waits ? way : undefined)
        if (!s.closed) timer = setInterval(() => push(enc.encode(': ping\n\n')), heartbeat)
      },
      pull: () => drained?.(),
      cancel() {
        clearInterval(timer)
        gone(r, s)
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

/** The server stops: ends the connections to an app's channels. Resolves when `leave` has run for each of them. */
export async function closeChannels(channels: Record<string, ChannelModule>): Promise<void> {
  const open = Object.entries(channels).flatMap(([name, mod]) =>
    // Another app of this process may have a channel of the same name.
    [...(hubs.get(name)?.sessions.values() ?? [])].filter((s) => s.mod === mod),
  )
  await Promise.all(open.map((s) => s.dismiss()))
}

/** Test helper: drops all hubs. */
export function resetChannels(): void {
  for (const stop of subscriptions.values()) stop()
  subscriptions.clear()
  hubs.clear()
}

export type { ClientFrame }
