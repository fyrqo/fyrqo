/**
 * `app` stores kept in step across server instances (RFC 0016): a store with `sync: true` publishes each change
 * through the app's `PubSub` (`drivers.pubsub`) and applies the changes the other instances publish. Server only: the
 * browser never loads this file.
 *
 * A message, on the topic `fyrqo:store:<id>` (`<id>:<key>` for a keyed instance), is JSON text, the same bytes on the
 * Rust runtime (`fyrqo::pubsub`; `test/spec/fixtures/pubsub.json` holds both to them):
 *
 *   {"f":1,"i":"<instance>","t":<time>,"v":<version>,"d":<the changed fields, in the serialized form>}
 *
 * - **Last write wins, per field.** A change carries a time `t` (milliseconds, later than every change its instance
 *   has seen) and the instance's id `i`. An instance takes a field from a message only when `(t, i)` is later than
 *   the field's last change, `i` deciding a tie: every instance ends with the same value whatever order the messages
 *   arrive in. A change made after another arrived is later than it, so it wins everywhere.
 * - **Its own messages are ignored** (`i` is this instance's id), and a change that arrived is not published again.
 * - **Only the same version** (`persist.version`): during a deploy, an instance of the previous release writes
 *   another shape.
 * - `$queue` orders steps on one instance only: two instances can each run one at the same time.
 */
import { PUBSUB_STORE_TOPIC, STORE_VERSION } from '#config/defaults'
import { isRecord } from '#config/guards'
import { deserialize, serialize } from '#config/serial'
import { randomHex } from '#config/text'
import { effect, onCleanup } from '#core'
import type { PubSub } from '#data'
import { type StoreSync, setStoreSync } from './store.ts'

/** The message format; a message of another is ignored. */
const FORMAT = 1

/** A change: when, and by which instance. */
export interface Stamp {
  t: number
  i: string
}

/** What one instance tells the others: who, when, the store's version, and the fields that changed. */
export interface SyncMessage extends Stamp {
  v: number
  d: Record<string, unknown>
}

/** A message as JSON text (`d` in the serialized form). Throws `SerialError` for a field that can't be serialized. */
export const encodeSync = (m: SyncMessage): string =>
  JSON.stringify({ f: FORMAT, i: m.i, t: m.t, v: m.v, d: serialize(m.d) })

/** A message from its text; `undefined` for one that isn't (another format, or not one of these). */
export function decodeSync(text: string): SyncMessage | undefined {
  try {
    const raw: unknown = JSON.parse(text)
    if (!isRecord(raw) || raw.f !== FORMAT) return undefined
    const { i, t, v } = raw
    const d = deserialize(raw.d)
    if (typeof i !== 'string' || typeof t !== 'number' || typeof v !== 'number' || !isRecord(d))
      return undefined
    return { i, t, v, d }
  } catch {
    return undefined
  }
}

/** Whether a change stamped `a` is later than one stamped `b` (none: any is). */
export const later = (a: Stamp, b: Stamp | undefined): boolean =>
  !b || a.t > b.t || (a.t === b.t && a.i > b.i)

/** The stores warned about once (a `sync` store without an adapter, or of another scope than `app`), by id. */
const warned = new Set<string>()

const warn = (id: string, message: string): void => {
  if (warned.has(id)) return
  warned.add(id)
  console.warn(`[fyrqo] store '${id}': ${message}`)
}

/**
 * How `sync` stores reach the other instances through `pubsub` (`undefined`: the app has none). `given` names
 * this instance in its messages; without it, a random id.
 */
export function storeSync(pubsub: () => PubSub | undefined, given?: string): StoreSync {
  // Made on first use, never when the server starts: a Worker may not make random values in its global scope,
  // where the handler is created.
  let mine: string | undefined = given
  const self = (): string => {
    mine ??= randomHex(8)
    return mine
  }
  return (id, options, fields, arrive) => {
    if (!options.sync) return
    if (options.scope !== 'app') {
      warn(
        id,
        "`sync` keeps `app` stores in step across instances; this store's instances are per request, session or browser, so it does nothing.",
      )
      return
    }
    const ps = pubsub()
    if (!ps) {
      warn(
        id,
        '`sync: true` needs a pub/sub adapter (`drivers.pubsub` in src/hooks.ts) to reach the other server instances: each instance keeps its own.',
      )
      return
    }
    const topic = PUBSUB_STORE_TOPIC + id
    const persist = options.persist
    const version = (typeof persist === 'object' ? persist.version : undefined) ?? STORE_VERSION
    // When each field last changed, here or on another instance.
    const at = new Map<string, Stamp>()
    // The latest time seen: this instance's changes are stamped after it.
    let clock = 0
    // The fields being written from a message: their change is not this instance's.
    let applying: ReadonlySet<string> | null = null
    const known: Record<string, unknown> = {}
    for (const [k, f] of fields) known[k] = f.peek()

    const receive = (text: string): void => {
      const m = decodeSync(text)
      if (!m || m.i === self() || m.v !== version) return
      if (m.t > clock) clock = m.t
      const take: Record<string, unknown> = {}
      for (const [k] of fields)
        if (Object.hasOwn(m.d, k) && later(m, at.get(k))) {
          at.set(k, { t: m.t, i: m.i })
          take[k] = m.d[k]
        }
      if (Object.keys(take).length === 0) return
      applying = new Set(Object.keys(take))
      try {
        arrive(take, 'another server instance')
      } finally {
        applying = null
      }
    }
    onCleanup(ps.subscribe(topic, receive))

    effect(() => {
      const changed: Record<string, unknown> = {}
      let any = false
      for (const [k, f] of fields) {
        const value = f.value
        if (Object.is(known[k], value)) continue
        known[k] = value
        if (applying?.has(k)) continue
        changed[k] = value
        any = true
      }
      if (!any) return
      clock = Math.max(Date.now(), clock + 1)
      const stamp = { t: clock, i: self() }
      for (const k of Object.keys(changed)) at.set(k, stamp)
      let text: string
      try {
        text = encodeSync({ ...stamp, v: version, d: changed })
      } catch (e) {
        console.error(`[fyrqo] store '${id}': a change can't be sent to the other instances:`, e)
        return
      }
      ps.publish(topic, text).catch((e: unknown) =>
        console.error(`[fyrqo] store '${id}': publishing a change failed:`, e),
      )
    })
  }
}

/** Makes `sync` stores reach the other instances through the app's `pubsub` (the server calls it once at start). */
export function installStoreSync(pubsub: () => PubSub | undefined): void {
  setStoreSync(storeSync(pubsub))
}
