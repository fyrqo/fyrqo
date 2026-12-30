/** The types of a channel: what `src/channels/<name>.ts` exports, and what its functions receive. */

import type { AppPlatform, Before } from '#router'
import type { HttpError } from '#router/answers'
import type { RateLimitKey } from '#spec'
import type { Contract, Given, Sent, ServerEvents } from './channel.ts'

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
  readonly platform: AppPlatform
  /** This connection's presence data (`set()` it; others see it in `presence()`). */
  readonly data: unknown
  /** Sends an event to this connection. */
  emit<K extends keyof ServerEvents<T> & string>(
    event: K,
    ...data: Sent<Given<ServerEvents<T>[K]>>
  ): void
  join(room: string): void
  leave(room: string): void
  /** Everyone in a room (this connection too, if it is in it): sends to them, or closes their connections. */
  to(room: string): Pick<Conn<T>, 'emit' | 'close'>
  /**
   * Ends the connection for good: `conn.close(error(401, 'Signed out'))`. The client gets the problem in `onError`, its
   * `state` is `closed`, and it asks again only after its next navigation. What still waits is let go, and `leave` runs.
   */
  close(why: HttpError): void
  /** Sends to every connection of this channel. */
  broadcast<K extends keyof ServerEvents<T> & string>(
    event: K,
    ...data: Sent<Given<ServerEvents<T>[K]>>
  ): void
  /** Presence data of a room's members, in join order. */
  presence(room: string): unknown[]
  set(data: unknown): void
}

/** `export const rateLimit` in a channel: how many messages one visitor may send in a window. */
export interface ChannelRateLimit {
  limit: number
  /** Seconds. */
  window: number
  /** `ip` (the default), `session` (`ctx.session.id`) or `global`: all visitors together. */
  key?: RateLimitKey
}

/** `export const connections` in a channel: how many connections to it one visitor may have open at once. */
export interface ChannelConnections {
  limit: number
  /** `ip` (the default), `session` (`ctx.session.id`) or `global`: all visitors together. */
  key?: RateLimitKey
}

/** A handler that has the name of a limit: an event of the contract may be called `connections`. */
type Handler = (conn: Conn, data: never) => unknown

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
  /**
   * Limits the messages of one visitor over all their connections. One past the limit does not reach its handler: a
   * call rejects with a 429, an event gives `onError` one, both with `retryAfter` in seconds.
   */
  rateLimit?: ChannelRateLimit | Handler
  /** Limits the open connections of one visitor. One past the limit is refused with 429, and the client tries again. */
  connections?: ChannelConnections | Handler
  [handler: string]: unknown
}
