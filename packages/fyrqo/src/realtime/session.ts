/**
 * One channel's connections: each `Session` with its queue, its handlers and its rooms, and the `Hub` that holds them.
 * How a connection is opened over HTTP is `./server.ts`.
 */

import {
  REALTIME_CLOSE_TIMEOUT,
  REALTIME_MAX_QUEUED_BYTES,
  REALTIME_MESSAGE_COST,
} from '#config/defaults'
import { readLate } from '#config/read-late'
import { SharedRun, shared } from '#config/shared-run'
import { resolveSchema } from '#openapi'
import type { AppPlatform } from '#router'
import { dataOf, unlessError } from '#router/answers'
import { isReserved } from './channel.ts'
import type { Comparison } from './check.ts'
import { Counts, type Visitor } from './limits.ts'
import type { ChannelModule, Conn } from './module.ts'
import {
  closes,
  closing,
  PING,
  type Problem,
  parseFrame,
  problemOf,
  type ServerFrame,
} from './protocol.ts'
import { Room, type Way } from './way.ts'

type HttpLike = { status: number; message: string }
export const isHttp = (e: unknown): e is HttpLike =>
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
  /** Whom the channel's limits count it as. */
  visitor?: Visitor | undefined
  /** Keeps the host up for work that no request waits for. */
  keep?: ((work: Promise<unknown>) => void) | undefined
}

const emitted = (comparison: Comparison | undefined, e: string, d: unknown): ServerFrame => {
  comparison?.event(e, d)
  return { t: 'emit', e, d: d ?? null }
}

/** What goes to other connections of the channel, from one of them (`conn`) and from anywhere else (`ctx.channels`). */
export const outward = (
  hub: Hub,
  comparison: Comparison | undefined,
  keep: ((work: Promise<unknown>) => void) | undefined,
): Pick<Conn, 'to' | 'broadcast'> => {
  const kept = (sent: Promise<void> | undefined): void => {
    if (sent) keep?.(sent)
  }
  return {
    to: (room) => ({
      emit: (e, d) => kept(hub.toRoom(room, emitted(comparison, e, d))),
      close: (why) => kept(hub.toRoom(room, closing(why))),
    }),
    broadcast: (e, d) => kept(hub.toAll(emitted(comparison, e, d))),
  }
}

const withData = readLate<Session, Pick<Conn, 'data'>>({ data: (s) => s.data })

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
  /** Why the app closed it (`conn.close(error(401))`). */
  refusal: Problem | undefined
  /** SSE sessions: the secret their POSTs must carry, sent only to this client in `hello`. */
  token: string | null = null
  /** Runs after each frame is handled (the Durable Object host saves the connection's state). */
  afterFrame: (() => void) | null = null
  /** Ends the connection from here, as its transport does that. */
  hangUp: (() => void) | null = null
  readonly platform: AppPlatform
  private out: Pick<Conn, 'to' | 'broadcast'> | undefined
  constructor(
    readonly id: string,
    readonly hub: Hub,
    readonly mod: ChannelModule,
    readonly locals: Record<string, unknown>,
    readonly url: URL,
    platform: unknown,
    readonly options: SessionOptions = {},
  ) {
    // Whatever the host passed (or nothing): its shape is the app's generated `Platform`, which Fyrqo can't see.
    // The one place a channel says so, as the request handler does for `ctx.platform`.
    this.platform = platform as AppPlatform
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
    // It may have ended just before its transport was there: the client is told why, and no more.
    const over = this.closed
    if (!over) {
      this.sink = sink
      this.room.begin(way)
    }
    for (const text of this.buffer ?? []) {
      if (this.closed !== over) break
      sink(text)
    }
    this.buffer = null
    if (over) this.cut()
  }

  /** Ends the transport, behind what is on its way to the client. */
  private cut(): void {
    try {
      this.hangUp?.()
    } catch {
      // The client has left at the same moment.
    }
  }

  /**
   * The app closes the connection. It is out of its rooms at once, `text` (the frame that says why) goes to the client,
   * and the transport ends behind that. `leave` follows, also when the client can't be told any more.
   */
  refuse(problem: Problem, text: string): void {
    if (this.closed) return
    this.refusal = problem
    const left = this.hub.close(this)
    this.options.keep?.(left)
    // Its transport is not there yet: `attach` tells it.
    if (this.buffer) {
      this.buffer.push(text)
      return
    }
    try {
      this.sink?.(text)
    } catch {
      // Nobody hears it.
    }
    this.cut()
  }

  conn(): Conn {
    // Made for the first handler: they are the same for each.
    this.out ??= outward(this.hub, this.options.comparison, this.options.keep)
    const { to, broadcast } = this.out
    const own: Omit<Conn, 'data'> = {
      id: this.id,
      locals: this.locals,
      url: this.url,
      platform: this.platform,
      emit: (e, d) => this.send(emitted(this.options.comparison, e, d)),
      join: (room) => this.hub.join(this, room),
      leave: (room) => this.hub.leave(this, room),
      to,
      broadcast,
      close: (why) => this.refuse(problemOf(why.status, why.message), JSON.stringify(closing(why))),
      presence: (room) => this.hub.presence(room),
      set: (data) => {
        this.data = data ?? null
      },
    }
    return withData(own, this)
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
    if (this.limited(text, max)) return Promise.resolve()
    this.max = max
    this.inbox.push(text)
    this.waiting += text.length + REALTIME_MESSAGE_COST
    return this.handled()
  }

  /**
   * Counts a message against the channel's `rateLimit`. One too many is answered here: it takes no place among those
   * that wait, and only the `id` of a call is read from it.
   */
  private limited(text: string, max: number): boolean {
    const { visitor } = this.options
    if (visitor?.messages === undefined || this.closed || text === PING) return false
    const problem = this.hub.counts.message(this.mod, visitor)
    if (!problem) return false
    const read = new TextEncoder().encode(text).byteLength <= max ? parseFrame(text) : null
    this.fail(problem, read?.t === 'rpc' ? read.id : undefined)
    return true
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
    // With nothing to finish they are out of their rooms at once: who comes next does not meet them.
    if (this.work) await this.finish()
    if (this.inbox.length > 0)
      console.warn(
        `[fyrqo] channel ${this.url.pathname}: ${this.inbox.length} messages of a client that left were let go: the one before them takes more than ${REALTIME_CLOSE_TIMEOUT} ms.`,
      )
    if (!this.hub.remove(this)) return
    // A connection may turn out to be dead in the middle of what is sent to a room. The others get that first, and what
    // `leave` tells them after it.
    await Promise.resolve()
    await this.leave()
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
    this.cut()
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
  /** What it gives back resolves when the frame is on its way. */
  room(room: string, frame: ServerFrame): Promise<void> | undefined
  all(frame: ServerFrame): Promise<void> | undefined
  /** Whether `to('conn:<id>')` for a connection this hub doesn't have goes through it too. */
  readonly conns?: boolean
}

/** Connections, rooms and presence of one channel (one Durable Object on Cloudflare). */
export class Hub {
  readonly sessions = new Map<string, Session>()
  /** For the channel's `rateLimit` and `connections`. */
  readonly counts = new Counts()
  /** Whether the log says already that clients are too slow. */
  warned = false
  private rooms = new Map<string, Set<Session>>()
  constructor(readonly relay: Relay | null = null) {}

  /** A session opens, or comes back. */
  add(s: Session): void {
    this.sessions.set(s.id, s)
    this.counts.add(s.options.visitor, 1)
  }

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
  toRoom(room: string, frame: ServerFrame, relayed = true): Promise<void> | undefined {
    const here = this.rooms.get(room)
    if (here) this.write(here, frame)
    // A connection's own room is relayed only to find it on another instance.
    const conn = room.startsWith('conn:')
    return relayed && (!conn || (this.relay?.conns && !here))
      ? this.relay?.room(room, frame)
      : undefined
  }
  /** A frame from another instance: to this hub's connections of `room`, or all of them (`null`). */
  deliver(room: string | null, text: string): void {
    const to = room === null ? this.sessions.values() : (this.rooms.get(room) ?? [])
    // Of all that is sent to a room, only what closes its connections begins like this.
    const why = text.startsWith('{"t":"error"') ? closes(JSON.parse(text)) : undefined
    for (const s of to) why ? s.refuse(why, text) : s.write(text)
  }
  toAll(frame: ServerFrame, relayed = true): Promise<void> | undefined {
    this.write(this.sessions.values(), frame)
    return relayed ? this.relay?.all(frame) : undefined
  }
  /** One text for all of them, however many there are. */
  private write(to: Iterable<Session>, frame: ServerFrame): void {
    const text = JSON.stringify(frame)
    const why = closes(frame)
    for (const s of to) why ? s.refuse(why, text) : s.write(text)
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
    this.add(s)
    for (const room of rooms) this.join(s, room)
    return s
  }
  /** Takes a session out of the hub, without its `leave`. `false`: it was out. */
  remove(s: Session): boolean {
    if (s.closed) return false
    s.end()
    this.sessions.delete(s.id)
    this.counts.add(s.options.visitor, -1)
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
