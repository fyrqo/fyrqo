/**
 * `ctx.channels`: what loaders, actions, endpoints, hooks and jobs send to an app's channels. It goes the way a
 * connection's own `to(room)` goes (`Hub`): this process, the broker (`drivers.pubsub`), or the rooms' Durable Objects.
 */

import { CLOUDFLARE_CHANNELS_BINDING } from '#config/defaults-hosts'
import type { PubSub } from '#data'
import type { Contract } from './channel.ts'
import { comparison } from './check.ts'
import type { Channels } from './client.ts'
import { type ChannelsNamespace, channelsNamespace, tellRoom } from './cloudflare.ts'
import type { ChannelModule, Conn } from './module.ts'
import { hubFor } from './server.ts'
import { Hub, outward } from './session.ts'

/** Sends to a channel from outside of its connections: to a room, or to all of them. */
export type ChannelSender<T = Contract> = Pick<Conn<T>, 'to' | 'broadcast'>

/** The app's channels, each with the events of its contract. */
export type ServerChannels = {
  readonly [N in keyof Channels]: ChannelSender<
    Channels[N] extends { contract: infer C } ? C : Contract
  >
}

/** What `ctx.channels` needs of the app. */
export interface SendersOptions {
  channels: Record<string, ChannelModule>
  /** The app's broker (`drivers.pubsub`), if it has one. */
  pubsub: () => PubSub | undefined
  /** The host's bindings in a request's or a job's platform. */
  env(platform: unknown): unknown
  waitUntil(platform: unknown, task: Promise<unknown>): void
  /** A host that keeps no connections (`vercel`): only a broker leads to a server that does. */
  host?: string | undefined
  /** Compares events with the contract (`api.validateResponses`). */
  check: boolean
}

/** The senders `make` gives, by the channel's name. */
export function sendersBy(make: (name: string) => ChannelSender): ServerChannels
export function sendersBy(make: (name: string) => ChannelSender): object {
  return new Proxy({}, { get: (_, name) => (typeof name === 'string' ? make(name) : undefined) })
}

/** A channel nothing can be sent to: each call throws, and says why. */
export function noSender(name: string, why: string): ChannelSender {
  const fail = (): never => {
    throw new Error(`[fyrqo] ctx.channels.${name}: ${why}`)
  }
  return { to: fail, broadcast: fail }
}

/** What a call says of a name that no channel here has. */
export const NOT_SERVED = 'this server does not serve that channel'

/** `ctx.channels` of an app without channels: a call says so. */
export const noChannels: ServerChannels = sendersBy((name) =>
  noSender(name, 'this server serves no channels (a module in src/channels/)'),
)

/** On Cloudflare a Worker has no connection of its own: a hub without any, whose relay is the rooms' objects. */
function objectsHub(ns: ChannelsNamespace, channel: string): Hub {
  return new Hub({
    conns: true,
    room: (room, frame) => {
      if (room.startsWith('conn:'))
        throw new Error(
          `[fyrqo] ctx.channels.${channel}: nobody knows which Durable Object has the connection of "${room}". Send to a room it has joined.`,
        )
      return tellRoom(ns, room, { op: 'room', channel, room, frame })
    },
    all: (frame) => tellRoom(ns, '', { op: 'all', channel, from: '', frame }),
  })
}

/** Makes `ctx.channels` for a request's or a job's platform. */
export function channelSenders(o: SendersOptions): (platform: unknown) => ServerChannels {
  return (platform) =>
    sendersBy((name) => {
      const mod = Object.hasOwn(o.channels, name) ? o.channels[name] : undefined
      if (!mod) return noSender(name, NOT_SERVED)
      if (o.host && !o.pubsub())
        return noSender(
          name,
          `${o.host} keeps no connections, so channels do not run there. With \`drivers.pubsub\` in src/hooks.ts it reaches the servers that have them.`,
        )
      const ns = channelsNamespace(o.env(platform), CLOUDFLARE_CHANNELS_BINDING)
      return outward(
        ns ? objectsHub(ns, name) : hubFor(name, o.pubsub),
        comparison(o.check, name, mod.contract),
        (task) => o.waitUntil(platform, task),
      )
    })
}
