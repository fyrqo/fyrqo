/**
 * `app` stores kept in step across server instances (RFC 0016): a store with `sync: true` publishes each change
 * through the app's `PubSub` (`drivers.pubsub`) and applies the changes the other instances publish. The workers of one
 * machine share every `app` store without a broker (`shareStores`), except one with `sync: false`. Server only: the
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
import {
  WORKER_CHANGES_INTERVAL,
  WORKER_STORE_INTERVAL,
  WORKER_STORE_SIZE,
  WORKER_STORES,
} from '#config/defaults-hosts'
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

/**
 * A message as JSON text (`d` in the serialized form). Throws `SerialError` for a field that can't be serialized;
 * `exact`: also for one that would arrive without its class.
 */
export const encodeSync = (m: SyncMessage, exact = false): string =>
  JSON.stringify({ f: FORMAT, i: m.i, t: m.t, v: m.v, d: serialize(m.d, exact) })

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

const warn = (id: string, message: string, once = id): void => {
  if (warned.has(once)) return
  warned.add(once)
  console.warn(`[fyrqo] store '${id}': ${message}`)
}

/** A change as it was sent, kept for who starts later. */
interface Told extends Stamp {
  text: string
}

/** What the workers of one machine know of their `app` stores. */
export interface WorkerStores extends Pick<PubSub, 'publish'> {
  /** `store` gets each change of its own as text, with the message where it has been read already. */
  subscribe(topic: string, store: (text: string, m?: SyncMessage) => void): () => void
  /** The latest change of every field, for a worker that starts later. */
  state(): string
  /** What another worker told: its changes, or its `state()`. */
  take(told: string): void
}

/**
 * The `app` stores of one worker, told to the others by `tell`. Each worker keeps the latest change of every field,
 * also of a store it has not made yet: a store made later begins with it.
 */
export function workerStores(tell: (changes: string) => Promise<void>): WorkerStores {
  const latest = new Map<string, Map<string, Told>>()
  const stores = new Map<string, (text: string, m?: SyncMessage) => void>()
  /** What goes to the others next, as one message. */
  let next: { changes: [topic: string, text: string][]; told: Promise<void> } | undefined
  let last = -Infinity
  /** The changes of one request go together and at once; after them, those of the next `WORKER_CHANGES_INTERVAL`. */
  const collect = (): { changes: [string, string][]; told: Promise<void> } => {
    const changes: [string, string][] = []
    const wait = last + WORKER_CHANGES_INTERVAL - performance.now()
    const due = new Promise<void>((go) => (wait > 0 ? setTimeout(go, wait) : go()))
    const told = due.then(() => {
      next = undefined
      last = performance.now()
      return tell(JSON.stringify(changes))
    })
    return { changes, told }
  }
  const keep = (topic: string, text: string, m = decodeSync(text)): void => {
    if (!m) return
    const fields = latest.get(topic) ?? new Map<string, Told>()
    // The one that changed last is the last to go.
    latest.delete(topic)
    for (const oldest of latest.keys()) {
      if (latest.size < WORKER_STORES) break
      latest.delete(oldest)
    }
    latest.set(topic, fields)
    const told: Told = { t: m.t, i: m.i, text }
    for (const k of Object.keys(m.d)) if (later(told, fields.get(k))) fields.set(k, told)
  }
  /** The messages that hold the latest change of any field, in the order they were made. */
  const messages = (topic: string): string[] =>
    [...new Set(latest.get(topic)?.values())]
      .sort((a, b) => (later(a, b) ? 1 : -1))
      .map((told) => told.text)
  return {
    publish(topic, text) {
      keep(topic, text)
      next ??= collect()
      next.changes.push([topic, text])
      return next.told
    },
    subscribe(topic, store) {
      stores.set(topic, store)
      for (const text of messages(topic)) store(text)
      return () => {
        if (stores.get(topic) === store) stores.delete(topic)
      }
    },
    state: () => JSON.stringify([...latest.keys()].map((topic) => [topic, ...messages(topic)])),
    take(told) {
      const changes: unknown = told ? JSON.parse(told) : []
      if (!Array.isArray(changes)) return
      for (const [topic, ...texts] of changes)
        for (const text of texts) {
          const m = decodeSync(text)
          keep(topic, text, m)
          stores.get(topic)?.(text, m)
        }
    },
  }
}

/** The other workers of this machine, where the server has several. */
let workers: WorkerStores | undefined

/** Makes `app` stores reach the other workers of this machine by `tell` (`joinWorkers`). */
export function shareStores(tell: (changes: string) => Promise<void>): WorkerStores {
  workers = workerStores(tell)
  return workers
}

/**
 * `changed` as the text of a message to the other workers. Without `sync: true` a store may hold what no message can
 * carry, or much: such a field stays with each worker (`alone`), and the server says so once.
 */
function carried(
  id: string,
  changed: Record<string, unknown>,
  alone: Set<string>,
  text: (d: Record<string, unknown>) => string,
): string {
  try {
    const all = text(changed)
    if (all.length <= WORKER_STORE_SIZE) return all
  } catch {}
  const rest: Record<string, unknown> = {}
  for (const [k, value] of Object.entries(changed)) {
    let why = ''
    try {
      if (text({ [k]: value }).length > WORKER_STORE_SIZE)
        why = `is larger than ${WORKER_STORE_SIZE / 1024} KB`
    } catch (e) {
      why = `can't be sent (${e instanceof Error ? e.message : e})`
    }
    if (why) {
      alone.add(k)
      warn(
        id,
        `\`${k}\` ${why}: each worker of this server keeps its own from now on. If that is meant, set \`sync: false\` on the store.`,
        `${id}.${k}`,
      )
    } else rest[k] = value
  }
  return Object.keys(rest).length > 0 ? text(rest) : ''
}

/**
 * How `app` stores reach the other instances: with `sync: true` through `pubsub` (`undefined`: the app has none), else
 * the other workers of this machine (`near`), if there are any. `given` names this instance in its messages; without
 * it, a random id.
 */
export function storeSync(
  pubsub: () => PubSub | undefined,
  given?: string,
  near: () => WorkerStores | undefined = () => workers,
): StoreSync {
  // Made on first use, never when the server starts: a Worker may not make random values in its global scope,
  // where the handler is created.
  let mine: string | undefined = given
  const self = (): string => {
    mine ??= randomHex(8)
    return mine
  }
  return (id, options, fields, arrive, known) => {
    const asked = options.sync
    if (asked === false) return
    if (options.scope !== 'app') {
      if (asked)
        warn(
          id,
          "`sync` keeps `app` stores in step across instances; this store's instances are per request, session or browser, so it does nothing.",
        )
      return
    }
    const broker = asked ? pubsub() : undefined
    const others = near()
    if (asked && !broker)
      warn(
        id,
        `\`sync: true\` needs a pub/sub adapter (\`drivers.pubsub\` in src/hooks.ts) to reach the other server instances: ${others ? 'only the workers of this machine share it' : 'each instance keeps its own'}.`,
      )
    const ps = broker ?? others
    if (!ps) return
    const topic = PUBSUB_STORE_TOPIC + id
    const persist = options.persist
    const version = (typeof persist === 'object' ? persist.version : undefined) ?? STORE_VERSION
    // When each field last changed, here or on another instance.
    const at = new Map<string, Stamp>()
    // The latest time seen: this instance's changes are stamped after it.
    let clock = 0
    for (const [k, f] of fields) known[k] = f.peek()
    // Fields changed here that the others have not been told of yet, and those that stay here.
    const waiting = new Set<string>()
    const alone = new Set<string>()

    const receive = (text: string, m = decodeSync(text)): void => {
      // Only a broker sends back what this instance published.
      if (!m || (broker && m.i === self()) || m.v !== version) return
      if (m.t > clock) clock = m.t
      const take: Record<string, unknown> = {}
      const stamp = { t: m.t, i: m.i }
      for (const [k] of fields)
        if (Object.hasOwn(m.d, k) && !alone.has(k) && later(m, at.get(k))) {
          at.set(k, stamp)
          waiting.delete(k)
          take[k] = m.d[k]
        }
      if (Object.keys(take).length === 0) return
      // An async schema may be at work for a while: a field changed since then, here or by a later message, stays.
      arrive(take, 'another server instance', (k) => at.get(k) === stamp)
    }
    onCleanup(ps.subscribe(topic, receive))

    /** Stamps what is changed here now: later than all that was seen. */
    const stamped = (names: Iterable<string>): Stamp => {
      clock = Math.max(Date.now(), clock + 1)
      const stamp = { t: clock, i: self() }
      for (const k of names) at.set(k, stamp)
      return stamp
    }
    let sent = -Infinity
    let next: ReturnType<typeof setTimeout> | undefined
    const send = (stamp = stamped(waiting)): void => {
      next = undefined
      sent = performance.now()
      const changed: Record<string, unknown> = {}
      for (const [k, f] of fields) if (waiting.has(k)) changed[k] = f.peek()
      waiting.clear()
      if (Object.keys(changed).length === 0) return
      const encoded = (d: Record<string, unknown>): string =>
        encodeSync({ ...stamp, v: version, d }, !asked)
      let text: string
      try {
        text = asked ? encoded(changed) : carried(id, changed, alone, encoded)
      } catch (e) {
        console.error(`[fyrqo] store '${id}': a change can't be sent to the other instances:`, e)
        return
      }
      if (!text) return
      ps.publish(topic, text).catch((e: unknown) =>
        console.error(`[fyrqo] store '${id}': publishing a change failed:`, e),
      )
    }
    onCleanup(() => clearTimeout(next))

    effect(() => {
      const changed: string[] = []
      for (const [k, f] of fields) {
        const value = f.value
        if (Object.is(known[k], value)) continue
        known[k] = value
        if (!alone.has(k)) changed.push(k)
      }
      if (changed.length === 0) return
      const stamp = stamped(changed)
      for (const k of changed) waiting.add(k)
      if (next !== undefined) return
      // To the workers of this machine, many changes go as one message: a store may change at every request.
      const wait = broker ? 0 : sent + WORKER_STORE_INTERVAL - performance.now()
      if (wait <= 0) send(stamp)
      else next = setTimeout(() => send(), wait)
    })
  }
}

/** Makes `sync` stores reach the other instances through the app's `pubsub` (the server calls it once at start). */
export function installStoreSync(pubsub: () => PubSub | undefined): void {
  setStoreSync(storeSync(pubsub))
}
