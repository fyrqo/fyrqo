/**
 * `server.limits.connections` (RFC 0045) on Node: how many connections of a worker are open at once. When one more
 * comes, the one that has been idle for the longest is closed. When none is idle, the new one is told that the server is
 * busy and closed after it. `fyrqo-server` does the same.
 *
 * A connection is idle while no request of it is at work: also while the next one's headers arrive, and before its first
 * one, for which it has `CONNECTION_FIRST` milliseconds. An answer that still goes out, an upload, an event stream and a
 * WebSocket keep it busy.
 */
import type { Server, Socket } from 'node:net'
import { CONNECTIONS_OVER, LIMIT_CONNECTIONS } from '#config/defaults'
import { CONNECTION_FIRST } from '#config/defaults-hosts'
import type { Deployed } from '../args.ts'
import type { ServeOptions } from '../types.ts'
import type { Front } from './listeners.ts'
import type { NodeRequest, NodeResponse } from './node.ts'

/** How to end a connection: with the protocol's own goodbye, and at once. */
export interface Ends {
  close(): void
  destroy(): void
}

/** An open connection. */
export interface Held {
  ends: Ends
  /** Its requests at work. */
  requests: number
  /** Since when it has none (`performance.now()`). */
  since: number
  /**
   * `over`: it came when all others were busy, so what it asks for is refused. `leaving`: it was closed for another one,
   * and its client has not gone yet.
   */
  state: 'counted' | 'over' | 'leaving' | 'closed'
}

/** The open connections of a worker. */
export class Connections {
  readonly #limit: number
  readonly #over: number
  readonly #first: number
  #counted = 0
  /** Those that count and have asked for nothing yet, the oldest first. */
  readonly #fresh = new Set<Held>()
  /** The others that count and are idle, the longest idle first. */
  readonly #idle = new Set<Held>()
  /** Those above the limit, the oldest first: few, and only for as long as it takes to end them. */
  readonly #extra = new Set<Held>()

  constructor(limit: number, over = CONNECTIONS_OVER, first = CONNECTION_FIRST) {
    this.#limit = limit
    this.#over = over
    this.#first = first
  }

  /** A new connection. */
  open(ends: Ends): Held {
    const held: Held = { ends, requests: 0, since: performance.now(), state: 'over' }
    if (this.#room()) {
      this.#count(held)
      this.#fresh.add(held)
    } else this.#leave(held)
    return held
  }

  /** A request has come on `held`: whether the server takes it. */
  begin(held: Held): boolean {
    if (held.state === 'over') {
      // The one that makes room is above the limit until it is gone, and must not push this one out.
      this.#extra.delete(held)
      // The server may have had time again since the connection came.
      if (this.#room()) this.#count(held)
      else this.#leave(held)
    }
    held.requests++
    this.#fresh.delete(held)
    this.#idle.delete(held)
    return held.state !== 'over'
  }

  /** The answer to a request is out, or its client has gone. */
  end(held: Held): void {
    held.requests--
    if (held.requests > 0 || held.state !== 'counted') return
    held.since = performance.now()
    this.#idle.add(held)
  }

  /** The connection has ended. */
  closed(held: Held): void {
    if (held.state === 'counted') this.#counted--
    this.#fresh.delete(held)
    this.#idle.delete(held)
    this.#extra.delete(held)
    held.state = 'closed'
  }

  #count(held: Held): void {
    held.state = 'counted'
    this.#counted++
  }

  /** The one that has been idle for the longest. */
  #oldest(): Held | undefined {
    const [fresh] = this.#fresh
    const [idle] = this.#idle
    if (!fresh || performance.now() - fresh.since < this.#first) return idle
    return idle && idle.since < fresh.since ? idle : fresh
  }

  /** Whether one more may count, after the longest idle one has made room for it. */
  #room(): boolean {
    if (this.#counted < this.#limit) return true
    const oldest = this.#oldest()
    if (!oldest) return false
    this.#fresh.delete(oldest)
    this.#idle.delete(oldest)
    this.#counted--
    oldest.state = 'leaving'
    this.#leave(oldest)
    oldest.ends.close()
    return true
  }

  /** `held` is above the limit. Past `CONNECTIONS_OVER` of them the oldest has no more time. */
  #leave(held: Held): void {
    this.#extra.add(held)
    if (this.#extra.size <= this.#over) return
    for (const oldest of this.#extra) {
      this.closed(oldest)
      oldest.ends.destroy()
      return
    }
  }
}

/** The TCP socket of a request, under TLS and HTTP/2's stand-in for a socket. */
function rawOf(socket: object): object {
  const under: unknown = Reflect.get(socket, '_parent')
  return typeof under === 'object' && under !== null ? under : socket
}

/** The limit on the listeners of a Node server. */
export class ConnectionLimit {
  readonly #connections: Connections
  readonly #held = new WeakMap<object, Held>()

  constructor(limit: number) {
    this.#connections = new Connections(limit)
  }

  /** Counts the connections of a listener. Those of a `node:net` server come again at the HTTP server behind it. */
  readonly watch = (listener: Server | Front['http']): void => {
    listener.on('connection', (socket: Socket) => {
      if (this.#held.has(socket)) return
      const destroy = (): void => void socket.destroy()
      const held = this.#connections.open({ close: destroy, destroy })
      this.#held.set(socket, held)
      socket.once('close', () => this.#connections.closed(held))
    })
  }

  /** Counts those of `front`, whose HTTP/2 sessions end with a goodbye. */
  watchFront(front: Front): void {
    this.watch(front.http)
    front.secure?.on('session', (session) => {
      const held = session.socket && this.#held.get(rawOf(session.socket))
      if (held) held.ends.close = () => session.close()
    })
  }

  /** `listener`, with a connection busy from its request to the end of the answer. */
  requests(
    listener: (req: NodeRequest, res: NodeResponse) => void,
  ): (req: NodeRequest, res: NodeResponse) => void {
    return (req, res) => {
      const held = this.#held.get(rawOf(req.socket))
      if (held) {
        const taken = this.#connections.begin(held)
        res.once('close', () => {
          this.#connections.end(held)
          // HTTP/2 has no `connection: close`.
          if (!taken && req.stream) held.ends.close()
        })
      }
      listener(req, res)
    }
  }

  /** A WebSocket: its connection is busy until it ends. */
  upgrade(req: NodeRequest): void {
    const held = this.#held.get(rawOf(req.socket))
    if (held) this.#connections.begin(held)
  }

  /** Whether the server is full and this request came on a connection above the limit. */
  refuses(socket: object): boolean {
    return this.#held.get(rawOf(socket))?.state === 'over'
  }
}

/** The runtime, when it does not tell a server of its connections (also in its `node:http`). */
const silent = (): string | undefined =>
  'Bun' in globalThis ? 'Bun' : 'Deno' in globalThis ? 'Deno' : undefined

/** The limit that `limits.connections` asks for; none on Bun and Deno. */
export function connectionLimit(limits: ServeOptions['limits']): ConnectionLimit | undefined {
  const limit = limits?.connections ?? LIMIT_CONNECTIONS
  return limit > 0 && !silent() ? new ConnectionLimit(limit) : undefined
}

/** What a server says of its options as it starts, also where the limit does nothing. */
export function startNotes({ notes, limits }: Deployed): void {
  for (const note of notes) console.warn(note)
  const runtime = silent()
  if (runtime && (limits?.connections ?? LIMIT_CONNECTIONS) > 0)
    console.warn(
      `[fyrqo] server.limits.connections does nothing on ${runtime}, which does not tell of its connections: run the server on Node, or set the limit at your reverse proxy.`,
    )
}
