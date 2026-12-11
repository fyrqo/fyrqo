import { STORE_DEBOUNCE, STORE_VERSION } from '#config/defaults'
import { batch, createRoot, currentScope, effect, type ReadonlySignal, Signal, signal } from '#core'
import { resolveStorage, type StorageDriver, type StorageKind } from './drivers.ts'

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
   * write: while it's `false` nothing is read or written, and saved data is removed.
   * Default `true`.
   */
  enabled?: boolean | (() => boolean)
}

export interface StoreOptions<T> {
  persist?: PersistOptions<T> | true
}

export interface StoreDefinition<T extends object> {
  readonly id: string
  readonly setup: () => T
  readonly options: StoreOptions<T>
}

export interface StoreMeta {
  readonly $id: string
  /** Resolves once persisted data has been loaded (immediately when not persisted). */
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
        Object.assign(state, JSON.parse(el.textContent ?? ''))
      } catch {}
    }
    reg.serverState = state
  }
  return reg.serverState?.[id] as Data | undefined
}

function signalFields(state: object): [string, Signal<unknown>][] {
  return Object.entries(state).filter((e): e is [string, Signal<unknown>] => e[1] instanceof Signal)
}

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
    const byKey = new Map(fields)
    const initial = Object.fromEntries(fields.map(([k, s]) => [k, s.peek()]))
    const hydrated = signal(false)

    const snapshot = (): Data => Object.fromEntries(fields.map(([k, s]) => [k, s.peek()]))
    const patch = (data: Data): void => {
      batch(() => {
        for (const key of Object.keys(data)) {
          const s = byKey.get(key)
          if (s) s.value = data[key]
        }
      })
    }

    let ready: Promise<void> = Promise.resolve()
    if (browser) {
      const fromServer = serverSnapshot(def.id)
      if (fromServer) patch(fromServer)
      const persist = def.options.persist === true ? {} : def.options.persist
      if (persist)
        ready = setupPersistence(def.id, persist as PersistOptions<object>, fields, patch, hydrated)
      else hydrated.value = true
    } else {
      hydrated.value = true
    }

    const meta: StoreMeta = {
      $id: def.id,
      $ready: ready,
      $hydrated: hydrated,
      $snapshot: snapshot,
      $patch: patch,
      $reset: () => patch(initial),
    }
    return Object.assign(state, meta) as Store<T>
  }, null)
}

interface Envelope {
  v: number
  d: Data
}

function setupPersistence(
  id: string,
  opts: PersistOptions<object>,
  fields: [string, Signal<unknown>][],
  patch: (data: Data) => void,
  hydrated: Signal<boolean>,
): Promise<void> {
  const driver = resolveStorage(opts.storage)
  const key = opts.key ?? `fyrqo:${id}`
  const on = (): boolean =>
    typeof opts.enabled === 'function' ? opts.enabled() : opts.enabled !== false
  const version = opts.version ?? STORE_VERSION
  const persisted = fields.filter(
    ([k]) => (!opts.pick || opts.pick.includes(k as never)) && !opts.omit?.includes(k as never),
  )
  const pick = (): Data => Object.fromEntries(persisted.map(([k, s]) => [k, s.peek()]))
  let applyingRemote = false
  let channel: BroadcastChannel | null = null
  // Writes and removals in order: a slow write can't bring the copy back after a removal.
  let last: Promise<unknown> = Promise.resolve()
  const run = (op: () => unknown): void => {
    last = last.then(op, op)
  }

  const allowed = new Set(persisted.map(([k]) => k))
  const applyRemote = (data: Data): void => {
    applyingRemote = true
    try {
      patch(Object.fromEntries(Object.entries(data).filter(([k]) => allowed.has(k))))
    } finally {
      applyingRemote = false
    }
  }

  const unwrap = (raw: unknown): Data | null => {
    if (!raw || typeof raw !== 'object') return null
    const env = raw as Envelope
    if (typeof env.v !== 'number' || !env.d) return null
    if (env.v === version) return env.d
    return opts.migrate ? opts.migrate(env.d, env.v) : null
  }

  const start = (): void => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let first = true
    effect(() => {
      for (const [, s] of persisted) s.value
      // Read inside the effect: granting or revoking consent saves or clears right away.
      const ok = on()
      if (first) {
        first = false
        return
      }
      if (applyingRemote) return
      // Consent just granted: restore what was saved before (if anything) instead of overwriting it.
      if (ok && !loaded) return void load()
      const data = pick()
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (!ok) return run(() => driver.remove(key))
        run(() => driver.set(key, { v: version, d: data } satisfies Envelope))
        channel?.postMessage(data)
      }, opts.debounce ?? STORE_DEBOUNCE)
    })
    // Other tabs (BroadcastChannel: every browser since 2022).
    if (opts.sync !== false && typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel(key)
      // Only while consent holds, as for this tab's own copy.
      channel.onmessage = (e: MessageEvent<Data>) => {
        if (on()) applyRemote(e.data)
      }
    }
  }

  let loaded = false
  const apply = (raw: unknown): void => {
    // Consent withdrawn while an async read was on its way: the read is dropped, and so is the copy.
    if (!on()) {
      run(() => driver.remove(key))
      return
    }
    try {
      const data = unwrap(raw)
      if (data) applyRemote(data)
    } catch (e) {
      // A failing `migrate` (or odd saved data) drops the saved copy instead of breaking the page.
      setTimeout(() => {
        throw e
      })
    }
    loaded = true
  }
  const load = (): Promise<void> | undefined => {
    const raw = driver.get(key)
    if (raw instanceof Promise) return raw.then(apply, () => apply(undefined))
    apply(raw)
  }
  const done = (): void => {
    hydrated.value = true
    start()
  }
  const pending = on() ? load() : undefined
  if (pending) return pending.then(done)
  done()
  return Promise.resolve()
}
