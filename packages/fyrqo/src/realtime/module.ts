/** The types of a channel: what `src/channels/<name>.ts` exports, and what its functions receive. */

import type { Before, Platform } from '#router'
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
