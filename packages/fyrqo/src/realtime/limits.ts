/**
 * What one visitor may do with a channel (RFC 0045): `export const rateLimit` and `connections`. Counted in the hub, so
 * in the process that holds the connections. The Rust runtime counts the same (crates/fyrqo/src/realtime/limits.rs).
 */
import { RATE_LIMIT_IPV6_PREFIX, RATE_LIMIT_KEY, REALTIME_RETRY_AFTER } from '#config/defaults'
import { countedAs } from '#config/ip'
import { Expiring } from '#data'
import type { RateLimitKey } from '#spec'
import type { ChannelModule } from './module.ts'
import { type Problem, problemOf } from './protocol.ts'

/** Whom each limit of a channel counts a connection as. A limit that the channel does not have names nobody. */
export interface Visitor {
  messages?: string
  connections?: string
}

// A function of one of these names is the handler of an event.
const messagesOf = ({ rateLimit }: ChannelModule) =>
  typeof rateLimit === 'object' ? rateLimit : undefined
const connectionsOf = ({ connections }: ChannelModule) =>
  typeof connections === 'object' ? connections : undefined

/** Whom the limits of `mod` count this visitor as; `who` finds their session or address. */
export function visitorOf(
  mod: ChannelModule,
  who: (key: 'ip' | 'session') => string | undefined,
): Visitor | undefined {
  const [messages, connections] = [messagesOf(mod), connectionsOf(mod)]
  if (!messages && !connections) return undefined
  const name = (key: RateLimitKey = RATE_LIMIT_KEY): string =>
    countedAs(key, who, RATE_LIMIT_IPV6_PREFIX)
  return {
    ...(messages ? { messages: name(messages.key) } : {}),
    ...(connections ? { connections: name(connections.key) } : {}),
  }
}

/** The counts of one hub. */
export class Counts {
  /** The open connections of each visitor who has one. */
  readonly #open = new Map<string, number>()
  /** The messages of each visitor in the window that runs. They outlive a connection: a new one starts no new window. */
  readonly #sent = new Expiring<{ n: number }>()

  /** Why `visitor` gets no other connection, if so. */
  full(mod: ChannelModule, visitor: Visitor | undefined): Problem | undefined {
    const name = visitor?.connections
    const most = name === undefined ? undefined : connectionsOf(mod)
    if (name === undefined || !most || (this.#open.get(name) ?? 0) < most.limit) return undefined
    return { ...problemOf(429, 'Too many open connections'), retryAfter: REALTIME_RETRY_AFTER }
  }

  /** A connection of `visitor` opened (`by` is 1) or ended (-1). */
  add(visitor: Visitor | undefined, by: 1 | -1): void {
    const name = visitor?.connections
    if (name === undefined) return
    const open = (this.#open.get(name) ?? 0) + by
    if (open > 0) this.#open.set(name, open)
    else this.#open.delete(name)
  }

  /** Counts a message. Why it is refused, if it is one too many. */
  message(mod: ChannelModule, visitor: Visitor | undefined): Problem | undefined {
    const name = visitor?.messages
    const rule = name === undefined ? undefined : messagesOf(mod)
    if (name === undefined || !rule) return undefined
    const window = rule.window * 1000
    const left = (window - (Date.now() % window)) / 1000
    const count = this.#sent.get(name) ?? { n: 0 }
    if (count.n++ === 0) this.#sent.set(name, count, left)
    if (count.n <= rule.limit) return undefined
    return { ...problemOf(429, 'Too many messages'), retryAfter: Math.ceil(left) }
  }
}
