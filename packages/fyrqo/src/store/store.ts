import { STORE_DEBOUNCE, STORE_VERSION } from '#config/defaults'
import { isRecord } from '#config/guards'
import { deserialize, SerialError, serialize } from '#config/serial'
import { batch, createRoot, currentScope, effect, type ReadonlySignal, Signal, signal } from '#core'
import { resolveStorage, type StorageDriver, type StorageKind } from './drivers.ts'
import { type ReconcileOptions, reconciler } from './reconcile.ts'
import { type Field, fieldOf } from './shape.ts'

type Data = Record<string, unknown>

export interface PersistOptions<T> {
  /** Where to persist. Default `local`. */
  storage?: StorageKind | StorageDriver
  /** Storage key. Default `fyrqo:<store id>`. */
  key?: string
  /** Bump when the persisted shape changes; `migrate` upgrades older data. */
  version?: number
  migrate?: (data: Data, fromVersion: number) => Data
  /** Only persist these signal fields (default: all writable signals). */
  pick?: (keyof T & string)[]
  /** Never persist these signal fields. */
  omit?: (keyof T & string)[]
  /** Keep other tabs in sync (BroadcastChannel). Default `true`. */
  sync?: boolean
  /** Delay writes by this many ms to coalesce bursts. Default 0 (next tick). */
  debounce?: number
  /**
   * Whether saving is allowed right now, e.g. `() => consent.value.preferences`. Checked on every
   * write: while it's `false` nothing is read or written. Turning it off removes the saved copy; a
   * store that starts off leaves it alone, and merges what changed meanwhile with it once allowed.
   * Default `true`.
   */
  enabled?: boolean | (() => boolean)
}

export interface StoreOptions<T> {
  persist?: PersistOptions<T> | true
  /**
   * Data from outside (the server's snapshot, the saved copy, other tabs) keeps the objects that didn't change, so
   * equal data updates nothing (RFC 0016). `key` names the field that identifies array items (default `'id'`);
   * `false` writes the data as it comes. Default `true`.
   */
  reconcile?: boolean | ReconcileOptions
}

export interface StoreDefinition<T extends object> {
  readonly id: string
  readonly setup: () => T
  readonly options: StoreOptions<T>
}

export interface StoreMeta {
  readonly $id: string
  /** Resolves once persisted data has been loaded, or its read failed (immediately when not persisted). */
  readonly $ready: Promise<void>
  /** True after persisted data has been applied. */
  readonly $hydrated: ReadonlySignal<boolean>
  /** Plain values of every writable signal field. */
  $snapshot(): Data
  /** Sets several fields at once (one batch). */
  $patch(data: Data): void
  /** Restores the values the store was created with. */
  $reset(): void
}

export type Store<T extends object> = T & StoreMeta

/** Defines a global store. Call `useStore(definition)` anywhere to get its instance. */
export function defineStore<T extends object>(
  id: string,
  setup: () => T,
  options: StoreOptions<T> = {},
): StoreDefinition<T> {
  return { id, setup, options }
}

const STATE_KEY = Symbol.for('fyrqo.state')
const STORES_KEY = Symbol.for('fyrqo.stores')

interface Registry {
  stores: Map<string, Store<object>>
  serverState?: Data | null
}

function browserRegistry(): Registry {
  const g = globalThis as { [STORES_KEY]?: Registry }
  g[STORES_KEY] ??= { stores: new Map() }
  return g[STORES_KEY]
}

function serverSnapshot(id: string): Data | undefined {
  const reg = browserRegistry()
  // Read again on a miss: a streamed page adds state for its later regions as they arrive.
  if (!reg.serverState?.[id] && typeof document !== 'undefined') {
    const state: Data = {}
    for (const el of document.querySelectorAll('#fyrqo-state,[data-fyrqo-state]')) {
      try {
        // The serialized form is an array; a page from before it (a cached one) has plain JSON.
        const raw: unknown = JSON.parse(el.textContent ?? '')
        const data = Array.isArray(raw) ? deserialize(raw) : raw
        if (isRecord(data)) Object.assign(state, data)
      } catch {}
    }
    reg.serverState = state
  }
  return reg.serverState?.[id] as Data | undefined
}

type Fields = [string, Field][]

/** The fields a store saves and restores: its signals, and its `reactive` objects. */
function signalFields(state: object): Fields {
  const out: Fields = []
  for (const [k, v] of Object.entries(state)) {
    const field = v instanceof Signal ? v : fieldOf(v)
    if (field) out.push([k, field])
  }
  return out
}

/** The plain value of each field. */
const values = (fields: Fields): Data => Object.fromEntries(fields.map(([k, s]) => [k, s.peek()]))

/**
 * Returns the store instance:
 *   - in the browser: one instance per page, shared by every island;
 *   - during server rendering: one instance per request, serialized for the client;
 *   - elsewhere on the server (outside a render): a fresh instance, so nothing leaks between requests.
 */
export function useStore<T extends object>(def: StoreDefinition<T>): Store<T> {
  const scope = currentScope()
  if (scope) {
    let map = scope.data.get(STORES_KEY) as Map<string, Store<object>> | undefined
    if (!map) {
      map = new Map()
      scope.data.set(STORES_KEY, map)
    }
    let store = map.get(def.id) as Store<T> | undefined
    if (!store) {
      store = create(def, false)
      map.set(def.id, store as Store<object>)
      let state = scope.data.get(STATE_KEY) as Map<string, () => unknown> | undefined
      if (!state) {
        state = new Map()
        scope.data.set(STATE_KEY, state)
      }
      const s = store
      state.set(def.id, () => s.$snapshot())
    }
    return store
  }
  if (typeof document === 'undefined') return create(def, false)
  const reg = browserRegistry()
  let store = reg.stores.get(def.id) as Store<T> | undefined
  if (!store) {
    store = create(def, true)
    reg.stores.set(def.id, store as Store<object>)
  }
  return store
}

function create<T extends object>(def: StoreDefinition<T>, browser: boolean): Store<T> {
  return createRoot(() => {
    const state = def.setup()
    const fields = signalFields(state)
    const initial = values(fields)

    const write =
      (merge: <V>(old: unknown, next: V) => V) =>
      (data: Data): void => {
        batch(() => {
          for (const [k, s] of fields)
            if (Object.hasOwn(data, k)) s.value = merge(s.peek(), data[k])
        })
      }
    const patch = write((_old, next) => next)
    // What arrives from outside the app's own code is reconciled.
    const arrive = write(reconciler(def.options.reconcile))

    // The read of the saved copy, when it is on its way (an async storage).
    let reading: Promise<void> | undefined
    if (browser) {
      const fromServer = serverSnapshot(def.id)
      if (fromServer) arrive(fromServer)
      const persist = def.options.persist === true ? {} : def.options.persist
      if (persist)
        reading = setupPersistence(def.id, persist as PersistOptions<object>, fields, arrive)
    }
    const hydrated = signal(!reading)

    const meta: StoreMeta = {
      $id: def.id,
      $ready: Promise.resolve(reading).then(() => {
        hydrated.value = true
      }),
      $hydrated: hydrated,
      $snapshot: () => values(fields),
      $patch: patch,
      $reset: () => patch(initial),
    }
    return Object.assign(state, meta) as Store<T>
  }, null)
}

/** A store's data in the serialized form; what can't be serialized is an error naming the store and the field. */
function encode(id: string, data: Data): unknown {
  try {
    return serialize(data)
  } catch (e) {
    throw e instanceof SerialError ? new SerialError(`${e.reason} in store ${id}`, e.path) : e
  }
}

interface Envelope {
  v: number
  /** `1`: `d` is in the serialized form (RFC 0016); absent in copies saved before it, as plain JSON. */
  f?: 1
  d: unknown
}

/**
 * What a tab tells the others after a write: the store's `version`, the fields it changed, and when. A tab takes
 * only messages of its own version: a field of another shape can't be migrated alone, from a partial patch.
 */
interface Message {
  v: number
  t: number
  d: Data
}

/** The time of a change whose write has not left yet: later than any time another tab can send. */
const PENDING = 1 / 0

function setupPersistence(
  id: string,
  opts: PersistOptions<object>,
  fields: Fields,
  patch: (data: Data) => void,
): Promise<void> | undefined {
  const driver = resolveStorage(opts.storage)
  const key = opts.key ?? `fyrqo:${id}`
  const on = (): boolean =>
    typeof opts.enabled === 'function' ? opts.enabled() : opts.enabled !== false
  const version = opts.version ?? STORE_VERSION
  const persisted = fields.filter(
    ([k]) => (!opts.pick || opts.pick.includes(k as never)) && !opts.omit?.includes(k as never),
  )
  let channel: BroadcastChannel | null = null
  // Writes and removals in order: a slow write can't bring the copy back after a removal. One that fails, at
  // once or later, is reported (the page's `error` event) and the next goes on: a later write saves every field.
  let last: Promise<unknown> = Promise.resolve()
  const run = (op: () => unknown): void => {
    last = last.then(op).then(undefined, reportError)
  }

  // What each field held when the effect last looked: a field that differs was changed here.
  const known = values(persisted)
  // When each field last changed, in this tab or in another: of two changes to one field the later
  // wins in every tab, whatever order the tabs hear of them in. `PENDING` while this tab's change
  // waits for its write: it wins over a saved copy read meanwhile and over another tab's change.
  const at: Record<string, number> = {}
  // The latest time seen: this tab's own times come after it. The fraction, one per tab, orders two
  // tabs that write in the same millisecond.
  let clock = 0
  const tab = Math.random()
  // When this tab last wrote to storage.
  let wrote = 0
  // 1 while a read of the saved copy is on its way, 2 once it has been applied.
  let loaded = 0
  // Whether a field changed here since the last write.
  let edited = false
  let wasOn = on()
  let timer: ReturnType<typeof setTimeout> | undefined

  // Takes the fields of `data` that are persisted and have no later change: an old or tampered
  // entry can't set a field that isn't listed.
  const merge = (data: Data, t: number): void => {
    const d: Data = {}
    for (const [k] of persisted)
      if (Object.hasOwn(data, k) && t > (at[k] ?? 0)) {
        at[k] = t
        d[k] = known[k] = data[k]
      }
    patch(d)
  }

  const unwrap = (raw: unknown): Data | null => {
    if (!raw || typeof raw !== 'object') return null
    const env = raw as Envelope
    if (typeof env.v !== 'number' || !env.d) return null
    let d: unknown
    try {
      d = env.f === 1 ? deserialize(env.d) : env.d
    } catch {
      return null
    }
    if (!isRecord(d)) return null
    if (env.v === version) return d
    return opts.migrate ? opts.migrate(d, env.v) : null
  }

  const save = (): void => {
    wrote = clock = Math.max(Date.now() + tab, clock + 1)
    const d = values(persisted)
    run(() => driver.set(key, { v: version, f: 1, d: encode(id, d) } satisfies Envelope))
  }
  const flush = (): void => {
    const ok = on()
    if (ok) save()
    else run(() => driver.remove(key))
    // Other tabs get the fields that changed, not all of them: a field this tab never touched
    // can't undo another tab's change to it.
    const d: Data = {}
    for (const [k, s] of persisted)
      if (at[k] === PENDING) {
        at[k] = wrote
        d[k] = s.peek()
      }
    edited = false
    if (ok) channel?.postMessage({ v: version, t: wrote, d } satisfies Message)
  }
  const schedule = (): void => {
    clearTimeout(timer)
    timer = setTimeout(flush, opts.debounce ?? STORE_DEBOUNCE)
  }

  const apply = (raw: unknown): void => {
    loaded = 0
    // Consent withdrawn while an async read was on its way: the read is dropped, and so is the copy.
    if (!on()) {
      flush()
      return
    }
    try {
      const data = unwrap(raw)
      if (data) merge(data, 1)
    } catch (e) {
      // A failing `migrate` (or odd saved data) drops the saved copy instead of breaking the page.
      reportError(e)
    }
    loaded = 2
    // Fields edited while the read was on its way were kept: save them with what was read.
    if (edited) schedule()
  }
  // A read that failed, at once or later: the saved copy may still be there, so nothing is written over it.
  // The store goes on in memory, and the next change (or grant) reads again before anything is saved.
  const unread = (e: unknown): void => {
    loaded = 0
    reportError(e)
    if (!on()) flush()
  }
  const load = (): Promise<void> | undefined => {
    loaded = 1
    let raw: unknown
    try {
      raw = driver.get(key)
    } catch (e) {
      unread(e)
      return
    }
    if (raw instanceof Promise) return raw.then(apply, unread)
    apply(raw)
  }

  // Runs from the start, before the saved copy is read: an edit made while an async read is on its
  // way is seen too.
  effect(() => {
    // Read inside the effect: granting or revoking consent saves or clears right away.
    const ok = on()
    const revoked = wasOn && !ok
    let changed = ok !== wasOn
    wasOn = ok
    for (const [k, s] of persisted) {
      const value = s.value
      if (known[k] !== value) {
        known[k] = value
        at[k] = PENDING
        changed = edited = true
      }
    }
    // While a read is on its way nothing is written, which would replace the saved copy: `apply`
    // saves or removes when it arrives. Only switching saving off removes the copy: while it is off
    // from the start (or since then), changes stay in memory, and granting merges them with it.
    if (!changed || loaded === 1 || (!ok && !revoked)) return
    // Consent just granted: restore what was saved before (if anything) instead of overwriting it.
    if (ok && !loaded) load()
    else schedule()
  })
  // Other tabs (BroadcastChannel: every browser since 2022).
  if (opts.sync !== false && typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel(key)
    channel.onmessage = ({ data: { v, t, d } }: MessageEvent<Message>) => {
      // Only while consent holds, as for this tab's own copy, and only from a tab of this version, before any
      // field or the clock moves: during a deploy, a tab of the app's previous (or next) version writes another
      // shape. Anything else sent on the channel (a tab of an older Fyrqo, without a version) is left alone too.
      if (!on() || !d || v !== version) return
      merge(d, t)
      if (t > clock) clock = t
      // This tab wrote after that one did, without its change: the saved copy may lack it.
      if (wrote > t) save()
    }
  }

  if (on()) return load()
}
