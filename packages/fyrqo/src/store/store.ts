declare const __FYRQO_BROWSER__: true | undefined
// Before the imports, as in `#core/reactive`: the browser build leaves out what only a server needs.
const server = typeof __FYRQO_BROWSER__ === 'undefined'

import { STORE_DEBOUNCE, STORE_GUARD_MESSAGE, STORE_VERSION } from '#config/defaults'
import { isRecord, trust } from '#config/guards'
import {
  BOOT_KEY,
  END_KEY,
  REFLECT_KEY,
  SESSION_KEY,
  STATE_KEY,
  STORES_KEY,
  URL_KEY,
} from '#config/keys'
import { pathExpression } from '#config/paths'
import { deserialize, SerialError, serialize, stringify } from '#config/serial'
import { describeIssues, type StandardResult, type StandardSchemaV1 } from '#config/standard-schema'
import {
  batch,
  computed,
  createContext,
  createRoot,
  currentScope,
  effect,
  isThenable,
  onCleanup,
  provide,
  type ReadonlySignal,
  type Scope,
  Signal,
  type SignalOptions,
  signal,
  untrack,
  useContext,
} from '#core'
import { activeScope, outside, ownEffects } from '#core/reactive'
import { type ReflectTarget, reflect } from './before-paint.ts'
import { resolveStorage, type StorageDriver, type StorageKind } from './drivers.ts'
import { type Envelope, openEnvelope } from './envelope.ts'
import { deep } from './equals.ts'
import { listen } from './listen.ts'
import { type ReconcileOptions, reconciler } from './reconcile.ts'
import { type Field, fieldOf, isPlainObject } from './shape.ts'

type Data = Record<string, unknown>

/** What `setup` returns besides state: functions and constants. */
type NoState =
  ((...args: never) => unknown) | string | number | bigint | boolean | symbol | null | undefined

/**
 * What a field of a store is, by its type: `state` for a signal or a `reactive` object, `readonly` for a computed or a
 * `readonly(signal)`.
 */
type Kind<F> =
  F extends Signal<infer _>
    ? 'state'
    : F extends ReadonlySignal<unknown>
      ? 'readonly'
      : F extends NoState
        ? never
        : 'state'

/** What a field holds: the value of a signal, or the `reactive` object itself. */
type Held<F> = F extends ReadonlySignal<infer V> ? V : F

type FieldsOf<T, As> = { [K in keyof T as As extends Kind<T[K]> ? K : never]: Held<T[K]> }

/**
 * A store's data by field, as `$snapshot()` gives it: the value of each signal, and each `reactive` object. A read-only
 * field is optional: a `readonly(signal)` is there and a computed is not, and one type stands for both.
 */
export type StoreData<T> = FieldsOf<T, 'state'> & Partial<FieldsOf<T, 'readonly'>>

/** What `$patch()` takes: any of a store's fields that hold state, without the read-only ones. */
export type StorePatch<T> = Partial<FieldsOf<T, 'state'>>

export interface PersistOptions<T> {
  /** Where to persist. Default `local`. */
  storage?: StorageKind | StorageDriver
  /** Storage key. Default `fyrqo:<store id>`. */
  key?: string
  /** Bump when the persisted shape changes; `migrate` upgrades older data. */
  version?: number
  migrate?: (data: Data, fromVersion: number) => Data
  /** Only persist these signal fields (default: all writable signals). */
  pick?: (keyof StoreData<T> & string)[]
  /** Never persist these signal fields. */
  omit?: (keyof StoreData<T> & string)[]
  /** Keep other tabs in sync (BroadcastChannel). Defaults to false for session storage, true otherwise. */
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
  /**
   * Drops a saved copy older than this (ms), counted from when it was written. One written "in the future" (the
   * clock was changed) counts as expired too, and so does one saved before write times were kept.
   */
  maxAge?: number
  /**
   * Fields mirrored onto `<html>` (RFC 0014): `{ mode: 'data-mode' }`, `{ mode: { attribute: 'data-mode', omit:
   * ['system'] } }` (those values leave it off), or `{ width: { property: '--sidebar-width' } }`. The build writes a
   * before-paint script that sets them from the saved copy, so the first frame is right; the store keeps them in
   * step after. Only `local` and `session` storage, which can be read before the paint.
   */
  reflect?: { [K in keyof StoreData<T> & string]?: ReflectTarget }
  /**
   * Who owns the state, which decides what the browser starts from (RFC 0014):
   *   - `'storage'` (default): the device. The saved copy, else the server's snapshot;
   *   - `'server'`: the server. Its snapshot when the page has one, which replaces the saved copy; without one (a
   *     prerendered page, offline) the saved copy;
   *   - `(server, saved) => data`: what it returns, given both (`undefined` when one is missing).
   */
  source?: 'storage' | 'server' | ((server: Data | undefined, saved: Data | undefined) => Data)
}

export interface StoreOptions<T> {
  persist?: PersistOptions<T> | true
  /**
   * Data from outside (the server's snapshot, the saved copy, other tabs) keeps the objects that didn't change, so
   * equal data updates nothing (RFC 0016). `key` names the field that identifies array items (default `'id'`);
   * `false` writes the data as it comes. Default `true`.
   */
  reconcile?: boolean | ReconcileOptions
  /**
   * Checks data arriving from outside (the server's snapshot, the saved copy, other tabs) with any Standard Schema
   * (`s.object(…)`, Zod, Valibot, ArkType…). What it rejects is dropped, and shown in development; what it accepts
   * is what it parsed to.
   */
  schema?: StandardSchemaV1
  /**
   * `'dirty'`: while the store differs from its baseline, leaving the page asks first (a client navigation, a
   * reload, closing the tab). `{ message }` words the question a client navigation asks.
   */
  guard?: 'dirty' | { message: string | (() => string) }
  /** Undo and redo: `history()`, with its options. Without it `$undo` and `$redo` do nothing. */
  history?: StoreHistory<keyof StoreData<T> & string>
  /**
   * `false`: only the store's own functions change it. `$patch`, `$reset` and `$revert` leave its type (pair it with
   * `readonly(signal)` for its fields). Saving, other tabs and the server's data still apply. Default `true`.
   */
  writable?: boolean
  /**
   * The paths the store lives on, as header rules match them: `/checkout` exactly, `/checkout/*` everything under
   * it. Leaving them by client navigation ends the instance and clears its saved copy; in development, using it
   * elsewhere is an error.
   */
  routes?: string[]
  /**
   * Which instance `useStore` gets on the server (RFC 0016). In the browser every scope is the page's one instance.
   *   - `'request'` (default): one per request, the same in hooks, guards, loaders, actions, endpoints and rendering;
   *   - `'session'`: one per session (`session` in the config), loaded from it on first use and saved to it when the
   *     response is ready, if it changed;
   *   - `'app'`: one per server (its workers share it) or isolate, for every request and user; never sent to the
   *     browser unless `handoff` says what may go. `persist` with a `storage` driver saves it on the server;
   *   - `'browser'`: none: the server renders the defaults, and sends nothing.
   */
  scope?: 'request' | 'session' | 'app' | 'browser'
  /**
   * What goes to the browser with a page that uses the store: `true` (the default, except for `app`), `false`, or the
   * fields that may (server-only fields such as tokens never reach the HTML).
   */
  handoff?: boolean | (keyof StoreData<T> & string)[]
  /**
   * `true` on an `app` store: every server instance (process, server or isolate) keeps it in step through the app's
   * pub/sub adapter (`drivers.pubsub` in src/hooks.ts). Each change is published, and of two changes to one field the
   * later one wins on every instance. Without an adapter it warns, and only the workers of one server share it, as they
   * do by default (`server.workers`), save for instances of classes and changes over 64 KB. `false`: each worker keeps
   * its own.
   */
  sync?: boolean
}

/** A field that differs from the baseline, by path (`email`, `address.city`): what it was and what it is. */
export interface Change {
  from: unknown
  to: unknown
}

export type Changes = Record<string, Change>

/** A store's fields: its signals and `reactive` objects, by name. */
export type Fields = [string, Field][]

/** What a store gives the `history()` it is created with. */
export interface HistoryHost {
  readonly fields: Fields
  /** Writes these fields, as one batch. */
  patch(data: Data): void
  /**
   * For the history's own notes of what each field holds. What arrives from outside (the saved copy, another tab) is
   * put in here as it is written, so it is no step to undo.
   */
  readonly known: Data
}

/** What `history()` gives a store. */
export interface HistoryControls {
  undo(): void
  redo(): void
  readonly canUndo: ReadonlySignal<boolean>
  readonly canRedo: ReadonlySignal<boolean>
  batch<R>(fn: () => R): R
}

/** Undo and redo for a store (`history()`); loaded only by apps that use it. */
export interface StoreHistory<K extends string = never> {
  attach(host: HistoryHost): HistoryControls
  /** Type only: the fields it was limited to, which its store has to have. */
  readonly '~fields'?: K
}

export interface UseStoreOptions {
  /** An instance of its own for this key (two editors, a list of widgets); without it, the one shared instance. */
  key?: string
}

export interface StoreDefinition<T extends object, W extends boolean = true> {
  readonly id: string
  readonly setup: () => T
  readonly options: StoreOptions<T>
  /** Type only: whether `$patch`, `$reset` and `$revert` are on the store (`writable`). */
  readonly '~writable'?: W
}

/** What `useStore` adds to the fields `T` of a store. */
export interface StoreMeta<T extends object = Record<string, Signal<unknown>>> {
  /** The store's id, and `:<key>` for a keyed instance. */
  readonly $id: string
  /**
   * Resolves once the store holds what it starts with: persisted data has been loaded (or its read failed), and an
   * async `schema` has checked what arrived. At once without either.
   */
  readonly $ready: Promise<void>
  /** True after persisted data has been applied. */
  readonly $hydrated: ReadonlySignal<boolean>
  /** Plain values of every writable signal field. */
  $snapshot(): StoreData<T>
  /** Sets several fields at once (one batch). */
  $patch(data: StorePatch<T>): void
  /** Back to the values the store was created with (`setup`'s): all fields, or these. */
  $reset(fields?: (keyof StoreData<T> & string)[]): void
  /** Back to the baseline (the data the store started from, or the last `$commit`): all fields, or these. */
  $revert(fields?: (keyof StoreData<T> & string)[]): void
  /**
   * The current state becomes the baseline: nothing is dirty. With what was saved (a `$snapshot()` taken before the
   * request), that is the baseline, and what changed while the request ran stays dirty.
   */
  $commit(saved?: object): void
  /** Whether anything differs from the baseline, compared all the way down. */
  readonly $dirty: ReadonlySignal<boolean>
  $isDirty(field: keyof StoreData<T> & string): boolean
  /** What differs from the baseline, by path. */
  $changes(): Changes
  /** Calls `fn` after each change (all fields, or these), outside components; returns the unsubscribe. */
  $subscribe(
    fn: (state: StoreData<T>, changes: Changes) => void,
    options?: { fields?: (keyof StoreData<T> & string)[] },
  ): () => void
  /** Ends this instance: its effects, saving and cross-tab sync stop, and later writes are dropped. */
  $dispose(): void
  /** With `history()`: one step back, or forward again. */
  $undo(): void
  $redo(): void
  readonly $canUndo: ReadonlySignal<boolean>
  readonly $canRedo: ReadonlySignal<boolean>
  /** Runs `fn` as one batch, and one undo step. */
  $batch<R>(fn: () => R): R
  /**
   * Runs async read-modify-write steps on this instance one at a time, in the order queued (for `app` and `session`
   * stores that requests share). A step that throws rejects its own promise; the next still runs.
   */
  $queue<R>(step: () => R | Promise<R>): Promise<R>
}

export type Store<T extends object> = T & StoreMeta<T>

/** A store defined with `writable: false`: only its own functions change it. */
export type ReadonlyStore<T extends object> = T &
  Omit<StoreMeta<T>, '$patch' | '$reset' | '$revert'>

/**
 * What a before-paint script handed over with `set(name, value)` (`fyrqo/before-paint`), or `undefined`: a store's
 * setup can start from the browser's state, so its island renders it the first time.
 */
export function bootValue(name: string): unknown {
  const values: unknown = Reflect.get(globalThis, BOOT_KEY)
  return values instanceof Map ? values.get(name) : undefined
}

/** The same signal, typed read-only: what a store returns for a field only its functions change. Free at run time. */
export const readonly = <T>(signal: ReadonlySignal<T>): ReadonlySignal<T> => signal

/** A computed of a store that updates only when its result changes (`equals` decides, `Object.is` by default). */
export function select<T extends object, R>(
  store: Store<T>,
  fn: (store: Store<T>) => R,
  options?: SignalOptions<R>,
): ReadonlySignal<R> {
  return computed(() => fn(store), options)
}

/** Defines a global store. Call `useStore(definition)` anywhere to get its instance. */
export function defineStore<T extends object>(
  id: string,
  setup: () => T,
  // The store's type is `setup`'s: options only follow it.
  options: StoreOptions<NoInfer<T>> & { writable: false },
): StoreDefinition<T, false>
export function defineStore<T extends object>(
  id: string,
  setup: () => T,
  options?: StoreOptions<NoInfer<T>>,
): StoreDefinition<T>
export function defineStore<T extends object>(
  id: string,
  setup: () => T,
  options: StoreOptions<NoInfer<T>> = {},
): StoreDefinition<T, boolean> {
  const { persist } = options
  // The build reads these (importing the server bundle) to write their before-paint script.
  if (typeof persist === 'object' && persist.reflect) {
    const g: unknown = Reflect.get(globalThis, REFLECT_KEY)
    const reflected = g instanceof Map ? g : new Map<string, unknown>()
    Reflect.set(globalThis, REFLECT_KEY, reflected.set(id, persist))
  }
  return { id, setup, options }
}

/**
 * @internal How the server keeps `sync` stores in step with its other instances (`store/sync.ts`), given each server
 * instance of a store: its instance id, options, fields, where data from outside goes, and what each field held when
 * it was last looked at. Whatever arrives is noted there too: a field that differs was changed on this instance.
 */
export type StoreSync = (
  id: string,
  options: StoreOptions<never>,
  fields: Fields,
  arrive: Arrive,
  known: Data,
) => void

/**
 * Takes data from outside: checked by the store's schema, and written. A promise while an async schema is at work.
 * `still`: whether a field takes this data once that is done (without it, a field that holds what it held). `notes`
 * get what each field then holds.
 */
type Arrive = (
  data: Data,
  from: string,
  still?: (field: string) => boolean,
  ...notes: Data[]
) => Promise<void> | undefined

interface Registry {
  stores: Map<string, object>
  /** The server's: `sync` stores reach the other instances through it. */
  sync?: StoreSync | undefined
  serverState?: Data | null
  /** Development only: the page's stores, published as `globalThis.__FYRQO_STORES__`. */
  devtools?: Map<string, object>
}

function registry(): Registry {
  const g = globalThis as { [STORES_KEY]?: Registry }
  g[STORES_KEY] ??= { stores: new Map() }
  return g[STORES_KEY]
}

/** @internal The server sets how `sync` stores reach its other instances. */
export function setStoreSync(sync: StoreSync | undefined): void {
  registry().sync = sync
}

/**
 * What the page on screen brought for a store that starts as `made`. `whole`: all of the page is there, so it is read
 * once for all stores.
 */
function serverSnapshot(id: string, made: Data, whole?: boolean): Data | undefined {
  const reg = registry()
  // Read again on a miss: a streamed page adds state for its later regions as they arrive.
  if (!(whole ? reg.serverState : reg.serverState?.[id]) && typeof document !== 'undefined') {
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
  const sent = reg.serverState?.[id] as Data | undefined
  // One that is made for every visitor says nothing of a field that nobody filled: this visitor may have something there.
  if (!sent || !document.querySelector('#fyrqo-state[data-everybody]')) return sent
  const filled = others(sent, made)
  return filled.length ? only(sent, filled) : undefined
}

/** The fields of `data` that are otherwise in `than`. */
const others = (data: Data, than: Data): string[] =>
  Object.keys(data).filter((k) => !deep(data[k], than[k]))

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
 * Returns the store instance shared by the islands on this page. Server rendering creates
 * an instance for each request and serializes it for the browser. Outside a render, each
 * server call gets a fresh instance. The `key` option selects a separate instance for each key.
 */
export function useStore<T extends object>(
  def: StoreDefinition<T, false>,
  options?: UseStoreOptions,
): ReadonlyStore<T>
export function useStore<T extends object>(
  def: StoreDefinition<T>,
  options?: UseStoreOptions,
): Store<T>
export function useStore<T extends object>(
  def: StoreDefinition<T, boolean>,
  options: UseStoreOptions = {},
): Store<T> {
  return use(def, options)
}

function use<T extends object>(
  def: StoreDefinition<T, boolean>,
  options: UseStoreOptions,
): Store<T> {
  const provided = options.key === undefined ? useContext(PROVIDED)?.get(def.id) : undefined
  // Only `provideStore` puts an instance of `def` under its id.
  if (provided && trust<Store<T>>(provided)) return provided
  const { key } = options
  const id = key === undefined ? def.id : `${def.id}:${key}`
  const { scope: where, handoff = where !== 'app' } = def.options
  // An `app` store is everybody's, and so is a computed that uses one.
  const scope = server && where === 'app' ? activeScope() : currentScope()
  const browser = !scope && typeof document !== 'undefined'
  // The server renders a browser-only store's defaults, and keeps nothing. Outside any request (a script, a test) it
  // makes a fresh instance, so nothing is shared by accident.
  if (!browser && where !== 'app' && (!scope || where === 'browser'))
    return create(def, id, key, false, () => {}, null)
  // One per page in the browser. On the server one per request, or per server instance (`app`).
  const stores = scope && where !== 'app' ? storesOf(scope) : registry().stores
  const store = instance(stores, id, (unregister) => {
    const make = (): Store<T> =>
      create(def, id, key, browser, unregister, where === 'session' ? scope : null)
    if (where !== 'app') return make()
    // The request that asks for it first does not own it: made outside any, its computeds, effects, storage and
    // `sync` live on.
    if (import.meta.env.DEV) checkRoutes(def, scope?.data.get(URL_KEY))
    return outside(make)
  })
  // In a render, what goes to the browser with the page.
  const state: unknown = server && scope?.data.get(STATE_KEY)
  if (server && state instanceof Map) {
    if (handoff)
      state.set(id, () => only(store.$snapshot(), handoff === true ? undefined : handoff))
    else if (
      import.meta.env.DEV &&
      where === 'app' &&
      def.options.handoff === undefined &&
      !warned.has(id)
    ) {
      warned.add(id)
      console.warn(
        `[fyrqo] store '${id}' (scope: 'app') is shared by every user, so a page that uses it sends none of it to the browser: islands start from its defaults. Set \`handoff\` to the fields that may go, or \`false\` to keep this quiet.`,
      )
    }
  }
  return store
}

/** Development: a store with `routes` is used on those pages only. `url`: the page's. */
function checkRoutes<T extends object>(def: StoreDefinition<T, boolean>, url: unknown): void {
  const { routes } = def.options
  const here: unknown = Reflect.get(Object(url), 'pathname')
  if (!routes || typeof here !== 'string') return
  if (!routes.some((r) => pathExpression(r, false).test(here)))
    throw new Error(
      `[fyrqo] useStore('${def.id}') on ${here}: this store lives on ${routes.join(', ')} only`,
    )
}

/** Development: the `app` stores already warned about. */
const warned = new Set<string>()

/** A request's instances, by store id. */
function storesOf(request: Scope): Map<string, object> {
  const known: unknown = request.data.get(STORES_KEY)
  if (known instanceof Map) return known
  const made = new Map<string, object>()
  request.data.set(STORES_KEY, made)
  return made
}

/** The instance under `id` in `stores`, made by `make` on first use. */
function instance<T extends object>(
  stores: Map<string, object>,
  id: string,
  make: (unregister: () => void) => Store<T>,
): Store<T> {
  const known = stores.get(id)
  // Only `make` puts a value under `id`, and ids are one store's: what is there is the `Store<T>` it made.
  if (known && trust<Store<T>>(known)) return known
  // A function of its own, which knows nothing of the request: an `app` store keeps it.
  const store = make(() => stores.delete(id))
  stores.set(id, store)
  return store
}

/** The instances `provideStore` gives the components below it, by store id. */
const PROVIDED = /* @__PURE__ */ createContext<ReadonlyMap<string, object> | null>(
  null,
  'fyrqo.stores',
)

/**
 * Runs `fn` (the components below) with an instance of `def` of their own: `useStore(def)` inside gets it, the
 * nearest provider winning. With `key`, it's that keyed instance (handed off and saved as one); without, it lives
 * with this provider only: it starts from `setup`, isn't saved, and ends with it. Context reaches the components
 * of one island (and the whole page on the server), not another island.
 */
export function provideStore<T extends object, R>(
  def: StoreDefinition<T, boolean>,
  fn: () => R,
  options: UseStoreOptions = {},
): R {
  let store: Store<T>
  if (options.key === undefined) {
    const own = create(def, def.id, undefined, false, () => {})
    onCleanup(own.$dispose)
    store = own
  } else store = use(def, options)
  const map = new Map(useContext(PROVIDED))
  map.set(def.id, store)
  return provide(PROVIDED, map, fn)
}

/** What differs between two values, by path: plain objects are compared field by field, anything else whole. */
function diff(from: unknown, to: unknown, path: string, out: Changes): void {
  if (Object.is(from, to)) return
  if (isPlainObject(from) && isPlainObject(to))
    for (const k of new Set([...Object.keys(from), ...Object.keys(to)]))
      diff(from[k], to[k], `${path}.${k}`, out)
  else if (!deep(from, to)) out[path] = { from, to }
}

/** Only `keys` of `data`, as `pick` does. */
const only = (data: Data, keys?: readonly string[]): Data =>
  keys ? Object.fromEntries(Object.entries(data).filter(([k]) => keys.includes(k))) : data

/**
 * On the server: whether the browser has to wait for the saved copy of a store. It is not there yet then, so the HTML
 * holds what the app shows meanwhile, not an empty state. An app's own driver may be asynchronous: only it knows.
 * `provideStore` gives no `request`: its stores are not saved.
 */
function readLater<T extends object>(
  { persist, scope }: StoreDefinition<T, boolean>['options'],
  request: unknown,
  browser: boolean,
): boolean {
  const storage = typeof persist === 'object' ? persist.storage : undefined
  return (
    !browser &&
    request !== undefined &&
    scope !== 'app' &&
    (storage === 'indexeddb' || typeof storage === 'object')
  )
}

function create<T extends object>(
  def: StoreDefinition<T, boolean>,
  id: string,
  key: string | undefined,
  browser: boolean,
  unregister: () => void,
  /** For a `session` store: the request's scope, with its session. */
  request?: Scope | null,
): Store<T> {
  if (import.meta.env.DEV) checkRoutes(def, browser ? location : currentScope()?.data.get(URL_KEY))
  return createRoot((dispose) => {
    const { schema, guard, history } = def.options
    const state = def.setup()
    const fields = signalFields(state)
    const defaults = values(fields)
    let disposed = false

    const write =
      (merge?: <V>(old: unknown, next: V) => V) =>
      (data: Data, ...notes: Data[]): void => {
        // A write after `$dispose` (a resource answering late) goes nowhere. The saved copy still arrives: what was
        // changed before is saved with it.
        if (disposed && !merge) return
        batch(() => {
          for (const [k, s] of fields)
            if (Object.hasOwn(data, k)) {
              s.value = merge ? merge(s.peek(), data[k]) : data[k]
              if (merge) for (const note of notes) note[k] = s.peek()
            }
        })
      }
    const patch = write()
    const reconciled = write(reconciler(def.options.reconcile))
    // The baseline: the data the store started with (the server's, then the saved copy's), then each `$commit`.
    const baseline = signal(defaults)
    // Until `$ready`, or a `$commit` before it, what arrives is what the store starts with.
    let starting = true
    // What the history, the persistence and the other server instances know of the fields.
    const undoable: Data = {}
    const known: Data = {}
    const told: Data = {}
    // What arrives from outside the app's own code is checked by the schema, if any, and reconciled. A part (a
    // picked copy, another tab's change) is checked as part of the whole, and only its fields are taken. What a field
    // then holds goes into `notes` before any effect runs: who compares with those sees no change made here.
    const arrive: Arrive = (data, from, still, ...notes) => {
      if (server) notes.push(told)
      const take = (d: Data): void => {
        const was = values(fields)
        const start = (): void => {
          if (!starting) return
          const next = { ...baseline.peek() }
          for (const [k, s] of fields) if (!Object.is(s.peek(), was[k])) next[k] = s.peek()
          baseline.value = next
        }
        // With the data, so nobody sees a change in between, and with what the app's own effects made of it.
        batch(() => {
          reconciled(d, undoable, ...notes)
          start()
        })
        start()
      }
      if (!schema) return void take(data)
      const before = values(fields)
      const checked = (r: StandardResult<unknown>): void => {
        if (r.issues) {
          if (import.meta.env.DEV)
            console.error(
              `[fyrqo] store ${id}: ${from} rejected by its schema: ${describeIssues(r.issues)}`,
            )
        } else if (isRecord(r.value)) {
          // A field that changed while an async schema was at work stays.
          const now = values(fields)
          take(
            only(r.value, Object.keys(data).filter(still ?? ((k) => Object.is(now[k], before[k])))),
          )
        }
      }
      const r = schema['~standard'].validate({ ...before, ...data })
      return r instanceof Promise ? r.then(checked).catch(reportError) : void checked(r)
    }

    // What the store waits for: an async schema, and the read of the saved copy from an async storage.
    let reading: Promise<void> | undefined
    let forget: (() => void) | undefined
    const fromServer = browser ? serverSnapshot(id, defaults) : undefined
    if (fromServer) reading = arrive(fromServer, 'the server snapshot', undefined, known)
    const persist = def.options.persist === true ? {} : def.options.persist
    // On the server only an `app` store is saved, to the driver the app chose; other tabs are the browser's.
    if (persist && (browser || def.options.scope === 'app')) {
      const own =
        persist.key === undefined || key === undefined
          ? persist
          : { ...persist, key: `${persist.key}:${key}` }
      if (browser || typeof own.storage === 'object')
        ({ reading, forget } = setupPersistence(
          id,
          (browser ? own : { ...own, sync: own.sync === true }) as PersistOptions<object>,
          fields,
          arrive,
          known,
          fromServer,
          reading,
        ))
      else if (import.meta.env.DEV)
        console.warn(
          `[fyrqo] store '${id}': saving on the server needs a \`persist.storage\` driver`,
        )
      // The page's attributes follow the fields the build reflected before the paint.
      const mirrored = browser ? own.reflect : undefined
      if (mirrored)
        effect(() => {
          for (const [k, f] of fields) {
            const to: ReflectTarget | undefined = Reflect.get(mirrored, k)
            if (to) reflect(document.documentElement, to, f.value)
          }
        })
    }
    // The next page of client navigation brings what the server says by then. A field takes it when that is not what the
    // server said before, and nobody has changed the field here since (`$dirty`). Whose state it is counts as at the
    // start (`persist.source`): of what the device saved, a field that is not the server's stays.
    if (browser) {
      const source = persist && (persist.source ?? 'storage')
      const choose = typeof source === 'function' ? source : undefined
      const said = { ...(source !== 'server' && defaults), ...fromServer }
      listen(document, 'fyrqo:state', () => {
        const sent = serverSnapshot(id, defaults, true) ?? {}
        const now = values(fields)
        const own = choose ? now : source === 'storage' ? said : baseline.peek()
        const news = others(sent, said).filter((k) => deep(now[k], own[k]) || deep(now[k], sent[k]))
        if (!news.length) return
        const fresh = only(sent, news)
        Object.assign(said, fresh)
        const taken: Data = {}
        const settle = (): void => {
          baseline.value = { ...baseline.peek(), ...taken }
        }
        const next = { ...fresh, ...choose?.(sent, now) }
        batch(() => {
          void arrive(next, 'the server snapshot', undefined, taken)?.then(settle)
          settle()
        })
      })
    }
    // The request's session, and other server instances (`sync`): the browser's build has neither.
    if (server && request) reading = fromSession(id, request, fields, arrive)
    if (server && !browser) registry().sync?.(id, def.options, fields, arrive, told)
    const hydrated = signal(server && readLater(def.options, request, browser) ? false : !reading)
    const dirty = computed(() => {
      const base = baseline.value
      return fields.some(([k, f]) => !deep(f.value, base[k]))
    })
    const changes = (base: Data, now: Data): Changes => {
      const out: Changes = {}
      for (const [k] of fields) diff(base[k], now[k], k, out)
      return out
    }

    if (browser && guard) {
      const message = (): string =>
        guard === 'dirty'
          ? STORE_GUARD_MESSAGE
          : typeof guard.message === 'function'
            ? guard.message()
            : guard.message
      const unload = (e: Event): void => e.preventDefault()
      const navigate = (e: Event): void => {
        const cancel: unknown = Reflect.get(Object(Reflect.get(e, 'detail')), 'cancel')
        if (typeof cancel === 'function' && !confirm(message())) cancel()
      }
      // Listening only while dirty: a `beforeunload` listener keeps some browsers from caching the page for Back.
      effect(() => {
        if (!dirty.value) return
        listen(globalThis, 'beforeunload', unload)
        listen(document, 'fyrqo:navigate-start', navigate)
      })
    }

    const steps = history?.attach({ fields, patch, known: undoable })
    const subscriptions = new Set<() => void>()
    let queue: Promise<unknown> = Promise.resolve()

    const meta: StoreMeta = {
      $id: id,
      $ready: Promise.resolve(reading).then(() => {
        starting = false
        if (!(server && readLater(def.options, request, browser))) hydrated.value = true
      }),
      $hydrated: hydrated,
      $snapshot: () => values(fields),
      $patch: import.meta.env.DEV ? (data) => patch(knownFields(id, fields, data)) : patch,
      $reset: (keys) => patch(only(defaults, keys)),
      $revert: (keys) => patch(only(baseline.peek(), keys)),
      // An event or an answer without any of the fields (`onClick={store.$commit}`) is no state.
      $commit: (saved) => {
        starting = false
        baseline.value =
          saved && fields.some(([k]) => Object.hasOwn(saved, k))
            ? { ...baseline.peek(), ...saved }
            : values(fields)
      },
      $dirty: dirty,
      $isDirty: (k) => !deep(fields.find(([f]) => f === k)?.[1].peek(), baseline.peek()[k]),
      $changes: () => changes(baseline.peek(), values(fields)),
      $subscribe: (fn, options) => {
        const watched = options?.fields
          ? fields.filter(([k]) => options.fields?.includes(k))
          : fields
        let last = values(watched)
        const stop = createRoot((end) => {
          effect(() => {
            for (const [, f] of watched) f.value
            const now = values(watched)
            const changed: Changes = {}
            for (const [k] of watched) diff(last[k], now[k], k, changed)
            last = now
            if (Object.keys(changed).length) untrack(() => fn(values(fields), changed))
          })
          return end
        }, null)
        subscriptions.add(stop)
        return () => {
          subscriptions.delete(stop)
          stop()
        }
      },
      $dispose: () => {
        if (disposed) return
        for (const stop of subscriptions) stop()
        dispose()
        disposed = true
        unregister()
        if (import.meta.env.DEV && browser) devtools()?.delete(id)
      },
      $undo: () => steps?.undo(),
      $redo: () => steps?.redo(),
      $canUndo: steps?.canUndo ?? signal(false),
      $canRedo: steps?.canRedo ?? signal(false),
      $batch: (fn) => (steps ? steps.batch(fn) : batch(fn)),
      $queue: (step) => {
        const run = queue.then(step)
        queue = run.then(undefined, () => {})
        return run
      },
    }
    const store = Object.assign(state, meta) as Store<T>
    const routes = def.options.routes
    if (routes && browser) {
      const rules = routes.map((r) => pathExpression(r, false))
      // `to` is where the navigation ended, after any redirect.
      const leave = (e: Event): void => {
        const to: unknown = Reflect.get(Object(Reflect.get(e, 'detail')), 'to')
        if (to instanceof URL && !rules.some((rule) => rule.test(to.pathname))) {
          forget?.()
          meta.$dispose()
        }
      }
      listen(document, 'fyrqo:navigate-end', leave)
    }
    if (import.meta.env.DEV && browser) devtools(true)?.set(id, store)
    if (server && !browser) ownEffects()
    return store
  }, null)
}

/** Development: `data` for `$patch`, after a word on names it can set nothing for (misspelt, a computed, a function). */
function knownFields(id: string, fields: Fields, data: Data): Data {
  const others = Object.keys(data).filter((k) => !fields.some(([f]) => f === k))
  if (others.length)
    console.warn(
      `[fyrqo] store '${id}': $patch set nothing for ${others.join(', ')}. The store has no signal or \`reactive\` object of that name.`,
    )
  return data
}

/** Development: the saved copy changes what the server rendered, so islands will change after they start. */
function mismatch(id: string, server: Data, data: Data): void {
  const fields = Object.keys(data).filter(
    (k) => Object.hasOwn(server, k) && !deep(server[k], data[k]),
  )
  if (fields.length)
    console.warn(
      `[fyrqo] store '${id}': the saved copy changes ${fields.join(', ')} from what the server rendered, so islands that show them change after they start. If the server owns this state, set \`persist.source: 'server'\`; if the device does, reflect it (\`persist.reflect\`) or set it before the paint (\`app.beforePaint\`).`,
    )
}

/** A request's session, as far as a `session` store needs it. */
interface SessionLike {
  get(key: string): unknown
  set(key: string, value: unknown): void
}

const isSession = (v: unknown): v is SessionLike =>
  typeof Reflect.get(Object(v), 'get') === 'function' &&
  typeof Reflect.get(Object(v), 'set') === 'function'

/**
 * A `session` store starts from its copy in the request's session (none once it expired: the defaults), and saves
 * itself there when the response is ready, if it changed.
 */
function fromSession(
  id: string,
  request: Scope,
  fields: Fields,
  arrive: Arrive,
): Promise<void> | undefined {
  // The server keeps the request's session behind a getter (`{ session }`): it is made when read.
  const session: unknown = Reflect.get(Object(request.data.get(SESSION_KEY)), 'session')
  const ends: unknown = request.data.get(END_KEY)
  if (!isSession(session) || !(ends instanceof Set)) {
    if (import.meta.env.DEV)
      console.warn(
        `[fyrqo] store '${id}' has scope: 'session', but this request has no session (set \`session\` in the config): it lives for the request only`,
      )
    return
  }
  const name = `fyrqo:${id}`
  const saved = session.get(name)
  // What the store starts with: anything else was changed by the request.
  const known = values(fields)
  let taken: Promise<void> | undefined
  try {
    const data: unknown = saved === undefined ? undefined : deserialize(saved)
    if (isRecord(data)) taken = arrive(data, 'the session copy', undefined, known)
  } catch (e) {
    // A copy from an older release, or one changed by hand: the defaults, and the next save replaces it.
    if (import.meta.env.DEV)
      console.warn(`[fyrqo] store '${id}': its session copy is unreadable`, e)
  }
  let start = stringify(known)
  ends.add(() => {
    const now = serialize(values(fields))
    if (JSON.stringify(now) !== start) session.set(name, now)
  })
  return taken?.then(() => {
    start = stringify(known)
  })
}

/** In development, every store of the page, for a devtools panel: `globalThis.__FYRQO_STORES__`. */
function devtools(create?: boolean): Map<string, object> | undefined {
  const reg = registry()
  if (create && !reg.devtools) {
    reg.devtools = new Map()
    Object.assign(globalThis, { __FYRQO_STORES__: reg.devtools })
  }
  return reg.devtools
}

/** A store's data in the serialized form; what can't be serialized is an error naming the store and the field. */
function encode(id: string, data: Data): unknown {
  try {
    return serialize(data)
  } catch (e) {
    throw e instanceof SerialError ? new SerialError(`${e.reason} in store ${id}`, e.path) : e
  }
}

/**
 * What a tab tells the others after a write: the store's `version`, the fields it changed, and when. A tab takes
 * only messages of its own version: a field of another shape can't be migrated alone, from a partial patch.
 * `f: 1`: the fields are in the serialized form, as in a saved copy.
 */
interface Message {
  v: number
  t: number
  f?: 1
  d: unknown
}

/** The time of a change whose write has not left yet: later than any time another tab can send. */
const PENDING = 1 / 0

function setupPersistence(
  id: string,
  opts: PersistOptions<object>,
  fields: Fields,
  arrive: Arrive,
  /** What each field held when the effect last looked: a field that differs was changed here. */
  known: Data,
  /** The server's snapshot, which `source` weighs against the saved copy. */
  server: Data | undefined,
  /** An async schema is still at work on it: the saved copy, which may replace it, is read after that. */
  checking: Promise<void> | undefined,
): { reading: Promise<void> | undefined; forget: () => void } {
  const driver = resolveStorage(opts.storage)
  const key = opts.key ?? `fyrqo:${id}`
  const on = (): boolean =>
    typeof opts.enabled === 'function' ? opts.enabled() : opts.enabled !== false
  const version = opts.version ?? STORE_VERSION
  const persisted = fields.filter(
    ([k]) => (!opts.pick || opts.pick.includes(k as never)) && !opts.omit?.includes(k as never),
  )
  let channel: BroadcastChannel | null = null
  Object.assign(known, values(persisted))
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
  // How many writes are on their way, and whether a newer state waits for them (1). Or it went out beside them when the
  // page was left (2): either can arrive last then, so it is written once more after them.
  let writing = 0
  let waits = 0
  // The store's pages are left: its copy goes.
  let gone = false
  // Whether the browser kept this page and has shown it again (Back).
  let back = false
  // Whether a field changed here since the last write.
  let edited = false
  let wasOn = on()
  // 1 while a read of the saved copy is on its way or being checked, 2 once it has been applied.
  let loaded = wasOn && checking ? 1 : 0
  let timer: ReturnType<typeof setTimeout> | undefined

  // Takes the fields of `data` that are persisted and have no later change: an old or tampered
  // entry can't set a field that isn't listed.
  const merge = (data: Data, t: number, from: string): Promise<void> | undefined => {
    const d: Data = {}
    for (const [k] of persisted)
      if (Object.hasOwn(data, k) && t > (at[k] ?? 0)) {
        at[k] = t
        d[k] = data[k]
      }
    return arrive(d, from, (k) => at[k] === t, known)
  }

  const unwrap = (raw: unknown): Data | null =>
    openEnvelope(raw, { version, maxAge: opts.maxAge, migrate: opts.migrate })

  // Writes the store as it is now, or removes the copy. One at a time: a slow write can't bring the copy back after a
  // removal, and what waits needs no line of its own, since every write holds the whole store of its moment. One that
  // fails, at once or later, is reported (the page's `error` event), and the next goes on.
  const save = (how = 1): void => {
    waits = writing && how
    if (waits === 1) return
    try {
      wrote = clock = Math.max(Date.now() + tab, clock)
      // Web storage writes synchronously, including the final pagehide flush.
      const done =
        gone || !on()
          ? driver.remove(key)
          : driver.set(key, {
              v: version,
              f: 1,
              w: Date.now(),
              d: encode(id, values(persisted)),
            } satisfies Envelope)
      if (!isThenable(done)) return
      writing++
      void Promise.resolve(done)
        .catch(reportError)
        .then(() => {
          if (--writing) return
          // Shown again: read before anything is written, so that what later pages saved stays.
          if (back && loaded === 1) void load()
          else if (waits) save()
        })
    } catch (e) {
      reportError(e)
    }
  }
  const flush = (): void => {
    clock = Math.max(Date.now() + tab, clock + 1)
    const t = clock
    // Other tabs get the fields that changed, not all of them: a field this tab never touched
    // can't undo another tab's change to it.
    const d: Data = {}
    for (const [k, s] of persisted)
      if (at[k] === PENDING) {
        at[k] = t
        d[k] = s.peek()
      }
    edited = false
    save()
    const tell = (message: Message): void => channel?.postMessage(message)
    if (on())
      try {
        tell({ v: version, t, d })
      } catch {
        // A browser copies no `URL` to another tab, but its serialized form. What has none was reported by `save`.
        try {
          tell({ v: version, t, f: 1, d: serialize(d) })
        } catch {}
      }
  }
  // Writes what waits for its time.
  const due = (): void => {
    if (!timer) return
    clearTimeout(timer)
    timer = undefined
    flush()
  }
  const schedule = (): void => {
    clearTimeout(timer)
    timer = setTimeout(due, opts.debounce ?? STORE_DEBOUNCE)
  }
  if (typeof document !== 'undefined' && typeof addEventListener === 'function') {
    // The page may end here, on a phone also one that is only hidden: there is no later for what waits.
    const leave = (): void => {
      due()
      if (waits === 1) save(2)
    }
    listen(document, 'visibilitychange', () => {
      if (document.hidden) leave()
    })
    listen(globalThis, 'pagehide', leave)
    // Pages after this one may have changed the copy, and told it nothing while it was kept.
    listen(globalThis, 'pageshow', (e) => {
      if (!Reflect.get(e, 'persisted') || !on()) return
      back = true
      loaded = 1
      if (!writing) void load()
    })
  }
  // A disposed instance saves what is still waiting for its write, and stops listening to other tabs.
  onCleanup(() => {
    due()
    channel?.close()
    channel = null
  })

  // Nothing was written until now, which would have replaced the saved copy. Fields edited meanwhile were kept: they
  // are saved with what was read. Without consent, the copy goes.
  const done = (): void => {
    loaded = 2
    if (edited || waits || !on()) schedule()
  }
  const apply = (raw: unknown): Promise<void> | undefined => {
    // Consent withdrawn while an async read was on its way: the read is dropped, and so is the copy.
    if (!on()) {
      loaded = 0
      flush()
      return
    }
    let taken: Promise<void> | undefined
    try {
      const saved = unwrap(raw) ?? undefined
      const { source } = opts
      const data = back
        ? saved
        : typeof source === 'function'
          ? source(server, saved)
          : source === 'server' && server
            ? undefined
            : saved
      if (data) {
        if (import.meta.env.DEV && server && !back) mismatch(id, server, data)
        // Read again, it is like a change in another tab: later than what this page changed before it was left.
        const { w } = Object(raw)
        taken = merge(data, (back && w) || 1, 'the saved copy')
      }
      // The store holds something other than the saved copy (the server's, also where there is none yet, or what
      // `source` chose): save it.
      if (data !== saved || (server && source === 'server')) edited = true
    } catch (e) {
      // A failing `migrate` (or odd saved data) drops the saved copy instead of breaking the page.
      reportError(e)
    }
    if (!taken) done()
    return taken?.then(done)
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
    return isThenable(raw) ? Promise.resolve(raw).then(apply, unread) : apply(raw)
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
      if (!Object.is(known[k], value)) {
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
  if ((opts.sync ?? opts.storage !== 'session') && typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel(key)
    channel.onmessage = async ({ data }: MessageEvent<Message>) => {
      const d = openEnvelope(data, { version })
      // Only while consent holds, as for this tab's own copy, and only from a tab of this version, before any
      // field or the clock moves: during a deploy, a tab of the app's previous (or next) version writes another
      // shape. Anything else sent on the channel (a tab of an older Fyrqo, without a version) is left alone too.
      if (!on() || !d) return
      const { t } = data
      const taken = merge(d, t, 'another tab')
      if (t > clock) clock = t
      await taken
      // This tab wrote after that one did, or its write is still on its way: the saved copy may lack that change.
      if (loaded === 2 && (wrote > t || writing)) save()
    }
  }

  // Leaving a store's routes: nothing waiting is written, and the saved copy goes.
  const forget = (): void => {
    clearTimeout(timer)
    timer = undefined
    gone = true
    save()
  }
  return { reading: wasOn ? (checking ? checking.then(load) : load()) : checking, forget }
}
