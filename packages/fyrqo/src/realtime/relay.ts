/**
 * Channel rooms across server instances (RFC 0016, RFC 0023): with `drivers.pubsub`, `conn.to(room)` and `broadcast`
 * on one instance reach the channel's connections on every other. A message, on the topic `fyrqo:ch:<channel>`, is
 * JSON text, the same bytes on the Rust runtime (`test/spec/fixtures/pubsub.json` holds both to them):
 *
 *   {"f":1,"i":"<instance>","r":"<room>" or null for every connection,"m":"<the frame, as JSON text>"}
 *
 * An instance ignores its own messages: it has sent the frame to its own connections already.
 */
import { PUBSUB_CHANNEL_TOPIC } from '#config/defaults'
import { isRecord } from '#config/guards'
import { randomHex } from '#config/text'
import type { PubSub } from '#data'
import type { Relay } from './session.ts'

/** The message format; a message of another is ignored. */
const FORMAT = 1

/** A frame for the connections of a room (`r`), or of the whole channel (`r: null`), from instance `i`. */
export interface RelayMessage {
  i: string
  r: string | null
  /** The frame, as the connections get it. */
  m: string
}

/** A relayed frame as JSON text. */
export const encodeRelay = (m: RelayMessage): string =>
  JSON.stringify({ f: FORMAT, i: m.i, r: m.r, m: m.m })

/** A relayed frame from its text; `undefined` for one that isn't. */
export function decodeRelay(text: string): RelayMessage | undefined {
  try {
    const raw: unknown = JSON.parse(text)
    if (!isRecord(raw) || raw.f !== FORMAT) return undefined
    const { i, r, m } = raw
    if (typeof i !== 'string' || typeof m !== 'string' || (r !== null && typeof r !== 'string'))
      return undefined
    return { i, r, m }
  } catch {
    return undefined
  }
}

/**
 * The relay of channel `name` through `ps`, and the stop of its subscription. `deliver` sends a frame from another
 * instance to this one's connections: of room `r`, or all of them (`null`).
 */
export function pubsubRelay(
  ps: PubSub,
  name: string,
  deliver: (room: string | null, text: string) => void,
): { relay: Relay; stop: () => void } {
  const instance = randomHex(8)
  const topic = PUBSUB_CHANNEL_TOPIC + name
  const send = (r: string | null, text: string): Promise<void> =>
    ps
      .publish(topic, encodeRelay({ i: instance, r, m: text }))
      .catch((e: unknown) =>
        console.error(`[fyrqo] channel ${name}: relaying a message failed:`, e),
      )
  const stop = ps.subscribe(topic, (text) => {
    const m = decodeRelay(text)
    if (m && m.i !== instance) deliver(m.r, m.m)
  })
  return {
    relay: {
      conns: true,
      room: (room, frame) => send(room, JSON.stringify(frame)),
      all: (frame) => send(null, JSON.stringify(frame)),
    },
    stop,
  }
}
