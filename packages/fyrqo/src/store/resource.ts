/**
 * Async data (RFC 0016): `resource` fetches from a source, shares one cache entry and one request per key, retries,
 * refetches when the page comes back, and `invalidate` marks entries stale. `mutation` runs a write with an
 * optimistic update that is undone, on its own, when the write fails.
 */
declare const __FYRQO_BROWSER__: true | undefined
// What only a server needs: the build of browser code defines the constant, and leaves it out.
const server = typeof __FYRQO_BROWSER__ === 'undefined'

import {
  RESOURCE_GC_TIME,
  RESOURCE_MAX_ENTRIES,
  RESOURCE_RETRY,
  RESOURCE_RETRY_DELAY,
  RESOURCE_RETRY_MAX_DELAY,
  RESOURCE_STALE_TIME,
  STORE_VERSION,
} from '#config/defaults'
import { trust } from '#config/guards'
import { BUILD_KEY, RESOURCE_COPY } from '#config/keys'
import { dropPrefetched, pageTime } from '#config/prefetched'
import {
  batch,
  computed,
  effect,
  onCleanup,
  type ReadonlySignal,
  type Signal,
  signal,
  untrack,
} from '#core'
import { recordWrites } from '#core/reactive'
import { resolveStorage, type StorageDriver, type StorageKind } from './drivers.ts'
import { deep } from './equals.ts'
import { isBrowser, persistedStore } from './helpers.ts'
import { listen } from './listen.ts'
import { type ReconcileOptions, reconciler } from './reconcile.ts'
import { UNDO, type Undo } from './shape.ts'

/** Where a resource is: nothing to fetch, a first fetch, a fetch over data it has, done, or failed. */
export type ResourceStatus = 'idle' | 'loading' | 'refreshing' | 'success' | 'error'

/** A cache key: a string, or an array whose first items can be matched as a prefix (`['product']`). */
export type ResourceKey = string | readonly unknown[]

/** The entries `invalidate` marks stale: a key (or the start of one), or a test of each key. */
export type KeyFilter = ResourceKey | ((key: readonly unknown[]) => boolean)

/** What a fetcher gets: a signal that aborts when its answer is no longer wanted. */
export interface FetchContext {
  readonly signal: AbortSignal
}

/** What `resource` returns. */
export interface Resource<T> {
  /** The last value fetched: `initial` (or `undefined`) until the first one arrives. */
  readonly data: ReadonlySignal<T | undefined>
  /** What the last fetch threw; `undefined` while one runs and after one that worked. */
  readonly error: ReadonlySignal<unknown>
  /** Whether a fetch is running. */
  readonly loading: ReadonlySignal<boolean>
  /** Where the resource is (`idle`, `loading`, `refreshing`, `success`, `error`). */
  readonly status: ReadonlySignal<ResourceStatus>
  /** When `data` last arrived (`Date.now()`), `0` before it has. */
  readonly updatedAt: ReadonlySignal<number>
  /** Fetches again, even when fresh; resolves when done. */
  refetch(): Promise<void>
}

/** Retries of a failed fetch. */
export interface RetryOptions {
  /** How many times to try again. */
  count?: number
  /** The wait before retry `attempt` (from 0), in ms. Default: 250 ms, doubled each time, at most 30 s. */
  delay?: (attempt: number) => number
}

/** When a resource fetches again on its own, if its data is stale. */
export interface RefetchOn {
  /** When the page is shown again (another tab or window was in front). */
  focus?: boolean
  /** When the browser is back online. */
  reconnect?: boolean
  /** Every this many ms while the page is shown; `0` never. */
  interval?: number
}

/** Options of `resource`. */
export interface ResourceOptions<T, S = true> {
  /** The value of `data` before the first fetch ends, and during server rendering. */
  initial?: T
  /**
   * Resources with one key share one entry: its data, its state and the request in flight. With a source, a
   * function of the source's value. Results under one key must be of one type.
   */
  key?: ResourceKey | ((source: S) => ResourceKey)
  /**
   * Keep the last result in storage under this key, so revisits render it at once while it is fetched again.
   * Without `key`, resources with one `cacheKey` share their entry, one for each value of the source.
   */
  cacheKey?: string
  /** Where the `cacheKey` copy is kept. Default `'session'`. */
  storage?: StorageKind | StorageDriver
  /**
   * The version of the `cacheKey` copy: one of another version is not used. Default: the build, so a release that
   * changes the code of an island starts without copies. With your own, they stay until you raise it.
   */
  version?: number
  /**
   * A result keeps the objects of the last one that didn't change, so an equal answer updates nothing.
   * `key` names the field that identifies array items (default `'id'`); `false` sets results as they come.
   */
  reconcile?: boolean | ReconcileOptions
  /** How long a result is fresh (ms): no fetch on use, focus or reconnect until then. Default `0`. */
  staleTime?: number
  /** How long a shared entry nothing uses is kept (ms). Default 5 minutes. */
  gcTime?: number
  /**
   * The most shared entries kept that nothing uses; past it, the least recently used goes. Also the most copies that
   * one `cacheKey` keeps in its storage. Default 100.
   */
  maxEntries?: number
  /** Keep showing the last data while the next source's first fetch runs. Default `false`. */
  keepPrevious?: boolean
  /** Try a failed fetch again: a count, or a count and the wait before each. Default `0`. */
  retry?: number | RetryOptions
  /** Fetch again when the page is shown, when back online, or on an interval. Default: none. */
  refetchOn?: RefetchOn
}

/** What a resource entry shares with code that doesn't know its data's type. */
interface Common {
  readonly key: readonly unknown[]
  readonly updatedAt: Signal<number>
  users: number
  stale: boolean
  /** The next answer is told as a new one, also if it is equal: what the page made of the last one is wrong. */
  anew?: boolean
  gc?: ReturnType<typeof setTimeout> | undefined
  /** Lets go of the store of its saved copy. The copy stays. */
  free?: (() => void) | undefined
  /** Starts a fetch with the latest resource's fetcher (`force`: even if one is running). */
  load?: ((force: boolean) => Promise<void>) | undefined
}

interface Entry<T> extends Common {
  readonly data: Signal<T | undefined>
  readonly error: Signal<unknown>
  readonly status: Signal<ResourceStatus>
  run: number
  abort?: AbortController | undefined
  pending?: Promise<void> | undefined
  /** When its last fetch began, and when what it holds was asked for (`performance.now()`). */
  began: number
  asOf: number
  /** The `initial` it took last. */
  seed?: T
}

const cache = new Map<string, Common>()

/** A key as text, with object keys in order, so equal keys are one entry. */
const idOf = (key: readonly unknown[]): string =>
  JSON.stringify(key, (_k, v: unknown) => {
    if (typeof v === 'bigint') return `${v}n`
    if (v instanceof Map || v instanceof Set) return [...v]
    return v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v
  })

const keyOf = (key: ResourceKey): readonly unknown[] => (typeof key === 'string' ? [key] : key)

const startsWith = (key: readonly unknown[], prefix: readonly unknown[]): boolean =>
  prefix.length <= key.length && prefix.every((p, i) => idOf([p]) === idOf([key[i]]))

function entry<T>(key: readonly unknown[], data: Signal<T | undefined>): Entry<T> {
  return {
    key,
    data,
    error: signal<unknown>(undefined),
    status: signal<ResourceStatus>(data.peek() === undefined ? 'idle' : 'success'),
    updatedAt: signal(0),
    users: 0,
    stale: false,
    run: 0,
    began: 0,
    asOf: -1,
  }
}

/** The shared entry for `id`, made if missing; the most recently used go last, and past `max` unused ones go. */
function shared<T>(id: string, make: () => Entry<T>, max: number): Entry<T> {
  const found = cache.get(id)
  // Resources under one key fetch one type (the documented rule of `key`).
  if (found && trust<Entry<T>>(found)) {
    cache.delete(id)
    cache.set(id, found)
    return found
  }
  const made = make()
  cache.set(id, made)
  trim(max, made)
  return made
}

/**
 * Frees the least recently used entries nothing uses (but `keep`) until at most `max` of them are left. Entries in
 * use are bounded by what is on the page.
 */
function trim(max: number, keep?: Common): void {
  const idle = (e: Common): boolean => !e.users && e !== keep
  let unused = 0
  for (const e of cache.values()) if (idle(e)) unused++
  for (const [k, e] of cache) {
    if (unused <= max) break
    if (!idle(e)) continue
    drop(k, e)
    unused--
  }
}

/** Takes an entry nothing uses out of the cache. */
function drop(id: string, e: Common): void {
  clearTimeout(e.gc)
  cache.delete(id)
  e.free?.()
}

/** Waits `ms`, or less if `signal` aborts first: `true` when the wait ran out. */
const wait = (ms: number, signal: AbortSignal): Promise<boolean> =>
  new Promise((done) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop)
      done(true)
    }, ms)
    const stop = (): void => {
      clearTimeout(timer)
      done(false)
    }
    signal.addEventListener('abort', stop, { once: true })
  })

const defaultDelay = (attempt: number): number =>
  Math.min(RESOURCE_RETRY_DELAY * 2 ** attempt, RESOURCE_RETRY_MAX_DELAY)

interface Fetching<T> {
  fetch: (signal: AbortSignal) => Promise<T>
  merge: (old: T | undefined, next: T) => T
  retries: number
  delay: (attempt: number) => number
}

/** Fetches into `e`: the latest fetch started is the one that writes, and an aborted one writes nothing. */
function start<T>(e: Entry<T>, how: Fetching<T>, force: boolean): Promise<void> {
  if (e.pending && !force) return e.pending
  e.abort?.abort()
  const controller = new AbortController()
  e.abort = controller
  const run = ++e.run
  const began = performance.now()
  e.began = began
  e.stale = false
  batch(() => {
    e.status.value = e.data.peek() === undefined ? 'loading' : 'refreshing'
    e.error.value = undefined
  })
  const latest = (): boolean => run === e.run && !controller.signal.aborted
  const pending = (async () => {
    for (let attempt = 0; ; attempt++) {
      try {
        const value = await how.fetch(controller.signal)
        if (!latest()) return
        batch(() => {
          e.data.value = how.merge(e.anew ? undefined : e.data.peek(), value)
          e.anew = false
          e.updatedAt.value = Date.now()
          e.status.value = 'success'
        })
        e.asOf = began
        return
      } catch (error) {
        if (!latest()) return
        if (attempt >= how.retries) {
          batch(() => {
            e.error.value = error
            e.status.value = 'error'
          })
          return
        }
        if (!(await wait(how.delay(attempt), controller.signal))) return
      }
    }
  })().finally(() => {
    if (e.pending === pending) e.pending = undefined
  })
  e.pending = pending
  return pending
}

/** Stops `e`'s fetch: no one wants its answer. It is back where it was before the fetch began. */
function stop<T>(e: Entry<T>): void {
  if (!e.pending) return
  e.abort?.abort()
  e.pending = undefined
  e.status.value =
    e.error.peek() !== undefined ? 'error' : e.data.peek() === undefined ? 'idle' : 'success'
}

type Source<S> = () => S | null | false | undefined
type Plain<T> = [
  fetcher: (ctx: FetchContext) => Promise<T>,
  options?: ResourceOptions<T> | undefined,
]
type Sourced<S, T> = [
  source: Source<S>,
  fetcher: (source: S, ctx: FetchContext) => Promise<T>,
  options?: ResourceOptions<T, S> | undefined,
]

const fromSource = <S, T>(args: Plain<T> | Sourced<S, T>): args is Sourced<S, T> =>
  typeof args[1] === 'function'

/** Whether a source has nothing to fetch. */
const nothing = (value: unknown): value is null | false | undefined =>
  value == null || value === false

/**
 * Async data with its state. In the browser it fetches at once (or when `source` gives a value, and again when the
 * value changes, aborting the old request). The server fetches nothing: there it shows `initial`, or it is `loading`.
 *   const product = resource(() => id.value, (id, { signal }) => api(`/products/${id}`, { signal }), { key: (id) => ['product', id] })
 */
export function resource<T>(
  fetcher: (ctx: FetchContext) => Promise<T>,
  options?: ResourceOptions<T>,
): Resource<T>
export function resource<S, T>(
  source: Source<S>,
  fetcher: (source: S, ctx: FetchContext) => Promise<T>,
  options?: ResourceOptions<T, S>,
): Resource<T>
export function resource<S, T>(...args: Plain<T> | Sourced<S, T>): Resource<T> {
  if (fromSource(args)) return sourced(args[0], args[1], args[2] ?? {})
  const [fetcher, options = {}] = args
  const { key, ...rest } = options
  return sourced<true, T>(
    () => true,
    (_, ctx) => fetcher(ctx),
    key === undefined ? rest : { ...rest, key: typeof key === 'function' ? key(true) : key },
  )
}

function sourced<S, T>(
  source: Source<S>,
  fetcher: (source: S, ctx: FetchContext) => Promise<T>,
  options: ResourceOptions<T, S>,
): Resource<T> {
  const {
    initial,
    cacheKey,
    staleTime = RESOURCE_STALE_TIME,
    gcTime = RESOURCE_GC_TIME,
    maxEntries = RESOURCE_MAX_ENTRIES,
    keepPrevious = false,
    retry = RESOURCE_RETRY,
    refetchOn = {},
  } = options
  const current = signal<Entry<T> | undefined>(undefined)
  // What the last entry showed when the source moved on: `keepPrevious` shows it until the next one has data.
  let previous: T | undefined
  const data = computed<T | undefined>(() => {
    const e = current.value
    if (!e) return undefined
    const value = e.data.value
    return value === undefined && keepPrevious && e.status.value === 'loading' ? previous : value
  })
  const status = computed<ResourceStatus>(() => current.value?.status.value ?? 'idle')
  /** Fetches the current entry with this resource's fetcher. On the server there is none: nothing is fetched there. */
  let own: ((force: boolean) => Promise<void>) | undefined
  const out: Resource<T> = {
    data,
    error: computed(() => current.value?.error.value),
    loading: computed(() => status.value === 'loading' || status.value === 'refreshing'),
    status,
    updatedAt: computed(() => current.value?.updatedAt.value ?? 0),
    refetch: () => own?.(true) ?? Promise.resolve(),
  }
  const { key: named } = options
  // What names the entry of a value of the source (`true`: there is none): `key`, or `cacheKey` and the value.
  const keyFor = (value: S): readonly unknown[] | undefined => {
    if (named !== undefined) return keyOf(typeof named === 'function' ? named(value) : named)
    return cacheKey ? [cacheKey, ...(value === true ? [] : [value])] : undefined
  }
  // `initial` (from the loader) is the first source's data; a later source starts with none. It wins over the
  // `cacheKey` copy, which may be older (RFC 0014), and replaces it.
  const make = (value: S, seed: T | undefined, key = keyFor(value) ?? []): Entry<T> => {
    if (!cacheKey) return entry(key, signal<T | undefined>(seed))
    const name = named === undefined && value === true ? cacheKey : `${cacheKey}:${idOf(key)}`
    const { storage = 'session' } = options
    const copy = persistedStore<T | undefined>(
      RESOURCE_COPY + name,
      seed,
      {
        storage,
        sync: false,
        // Without a version of its own, a copy is for the browser code of the build that saved it.
        version: options.version ?? (Number(Reflect.get(globalThis, BUILD_KEY)) || STORE_VERSION),
        ...(seed === undefined ? {} : { source: () => ({ value: seed }) }),
      },
      false,
    )
    if (name !== cacheKey) {
      // The names of the copies that this `cacheKey` has in the storage, the newest one last.
      const list = persistedStore<string[]>(`${RESOURCE_COPY}${cacheKey}:`, [], { storage }, false)
      void list.$ready.then(() => {
        const names = [...list.value.peek().filter((n) => n !== name), name]
        for (const old of names.splice(0, names.length - (maxEntries || 1)))
          void resolveStorage(storage).remove(RESOURCE_COPY + old)
        list.value.value = names
      })
    }
    return { ...entry(key, copy.value), free: copy.$dispose }
  }

  // On the server, nothing is fetched or shared between requests: the resource shows `initial`, or without one what
  // the browser shows first, a fetch that runs.
  if (server && !isBrowser()) {
    if (!nothing(source())) {
      const e = entry([], signal<T | undefined>(initial))
      if (initial === undefined) e.status.value = 'loading'
      current.value = e
    }
    return out
  }

  const how: Fetching<T> = {
    fetch: () => Promise.reject(new Error('resource: no source')),
    merge: reconciler(options.reconcile),
    retries: typeof retry === 'number' ? retry : (retry.count ?? RESOURCE_RETRY),
    delay: (typeof retry === 'object' && retry.delay) || defaultDelay,
  }
  const stale = (e: Entry<T>): boolean =>
    e.stale || e.data.peek() === undefined || Date.now() - e.updatedAt.peek() >= staleTime
  let first = true
  let last: S | undefined

  const release = (e: Entry<T>): void => {
    if (--e.users > 0) return
    stop(e)
    e.load = undefined
    trim(maxEntries)
    const id = idOf(e.key)
    // Whoever uses or drops it before then stops the timer. One of more than 24.8 days would end at once, so past 23
    // (`Infinity` too) there is none.
    if (cache.get(id) === e && gcTime < 2e9) e.gc = setTimeout(() => drop(id, e), gcTime)
  }

  const attach = (value: S | null | false | undefined): void => {
    const old = current.peek()
    if (nothing(value)) {
      current.value = undefined
      own = undefined
      if (old) release(old)
      return
    }
    const key = keyFor(value)
    const seed = first ? initial : undefined
    first = false
    const seeded = (): Entry<T> => make(value, seed, key)
    const e = key ? shared(idOf(key), seeded, maxEntries) : seeded()
    // What a page brings is newer than what was asked for before the page was. (An `initial` that is always the same
    // and is not fresh, such as an empty list, only stands in until the first answer.)
    const at = pageTime()
    if (seed !== undefined && at > e.asOf && (staleTime > 0 || !deep(seed, e.seed))) {
      if (e.began < at) stop(e)
      batch(() => {
        e.data.value = how.merge(e.data.peek(), seed)
        e.error.value = undefined
        e.status.value = e.pending ? 'refreshing' : 'success'
        // `initial` is fresh for `staleTime`: with none, it is fetched again once, as before. A page that was fetched
        // ahead has it from then.
        if (staleTime > 0) e.updatedAt.value = Date.now() - (at && performance.now() - at)
      })
      e.asOf = at
      e.seed = seed
      e.stale = false
    }
    // `refetch` uses this resource's fetcher; `invalidate` the latest reader's.
    own = (force) => start(e, { ...how, fetch: (signal) => fetcher(value, { signal }) }, force)
    e.load = own
    // One name for every value: what the entry holds belongs to the value before.
    const other =
      last !== undefined &&
      named !== undefined &&
      typeof named !== 'function' &&
      !deep<unknown>(value, last)
    last = value
    if (other && import.meta.env.DEV)
      console.warn(
        `[fyrqo] resource ${idOf(e.key)}: its source gave another value, and \`key\` is the same for both, so the page shows the last result until the new one is there. Make \`key\` a function of the value: \`key: (id) => ['product', id]\`.`,
      )
    if (e === old) {
      if (other) void own(true)
      return
    }
    previous = data.peek()
    e.users++
    clearTimeout(e.gc)
    current.value = e
    if (old) release(old)
    // Under a `key`, one request serves every reader; under only a `cacheKey`, each mount fetches and the newest
    // answer is the one that counts, as before keys.
    if (other || stale(e)) void own(other || named === undefined)
  }

  effect(() => {
    const value = source()
    untrack(() => attach(value))
  })

  const again = (): void => {
    const e = current.peek()
    if (e && document.visibilityState !== 'hidden' && stale(e)) void e.load?.(false)
  }
  const shown = (): void => {
    if (document.visibilityState === 'visible') again()
  }
  if (refetchOn.focus) listen(document, 'visibilitychange', shown)
  if (refetchOn.reconnect) listen(globalThis, 'online', again)
  const timer = refetchOn.interval ? setInterval(again, refetchOn.interval) : undefined
  onCleanup(() => {
    clearInterval(timer)
    const e = current.peek()
    current.value = undefined
    if (e) release(e)
  })
  return out
}

/**
 * Marks the shared entries whose key starts with `filter` (or passes it) stale, and fetches again the ones in use.
 *   await invalidate(['product'])
 */
export function invalidate(filter: KeyFilter): Promise<void> {
  return renew(filter)
}

/** `anew`: the next answer is told as a new one, also if it is what the last one was. */
function renew(filter: KeyFilter, anew?: boolean): Promise<void> {
  const match =
    typeof filter === 'function'
      ? filter
      : (key: readonly unknown[]) => startsWith(key, keyOf(filter))
  const runs: Promise<void>[] = []
  for (const e of cache.values()) {
    if (!match(e.key)) continue
    e.stale = true
    if (anew) e.anew = true
    const run = e.users ? e.load?.(true) : undefined
    if (run) runs.push(run)
  }
  return Promise.all(runs).then(() => undefined)
}

/** One optimistic update still on the page: how to apply it again, and how to undo what it wrote, by place. */
interface Layer {
  apply: () => void
  undo: [place: object, how: Undo][]
  settled?: boolean
}
const layers: Layer[] = []

/** Applies `layer`, keeping what each signal and `reactive` object it writes was before. */
function apply(layer: Layer): void {
  // By the first write of each; `reactive` adds its objects itself.
  const marks = new Map<object, () => Undo>()
  const outer = UNDO.update
  UNDO.update = { marks, made: new Map() }
  try {
    // Untracked: an effect that runs a mutation does not depend on what the update reads.
    recordWrites(
      () => untrack(layer.apply),
      (s, prev) => {
        if (marks.has(s) || !UNDO.update) return
        marks.set(s, () => {
          const after = s.peek()
          const same = (): boolean => Object.is(s.peek(), after)
          return {
            after,
            same,
            back(later) {
              if (later || !same()) return true
              s.value = prev
            },
          }
        })
      },
    )
  } finally {
    UNDO.update = outer
    layer.undo = [...marks].map(([place, mark]): [object, Undo] => [place, mark()]).reverse()
  }
}

/**
 * Takes the change of `layer` back, and tells whether something else changed the same thing since: that stays then.
 * The updates after it are undone too, and applied again over the result. One of them that is no longer as it left the
 * page stays as it is: the visitor went on with it, or it is in the server's answer already. It is not applied twice.
 */
function rollback(layer: Layer): boolean {
  const at = layers.indexOf(layer)
  layers.splice(at, 1)
  const again: Layer[] = []
  /** What stays, by place. */
  const held = new Map<object, Undo>()
  for (const l of layers.slice(at).reverse()) {
    const same = l.undo.every(([place, how]) => !held.has(place) && how.same())
    for (const [place, how] of l.undo)
      if (same) how.back()
      else held.set(place, how)
    if (same) again.unshift(l)
  }
  const mixed = layer.undo.filter(([place, how]) => how.back(held.get(place)))
  again.forEach(apply)
  return mixed.length > 0
}

/** Lets go of the settled updates that no update before them can undo any more. */
function settle(): void {
  while (layers[0]?.settled) layers.shift()
}

/** Options of `mutation`. */
export interface MutationOptions<I, R> {
  /** Changes the page at once, as if the write had worked; undone on its own when it fails. */
  optimistic?: (input: I) => void
  /**
   * The resource keys to mark stale and fetch again when the write worked. A list of keys also counts when it failed
   * and something else has changed a signal since that `optimistic` changed.
   */
  invalidate?: readonly KeyFilter[] | ((result: R, input: I) => readonly KeyFilter[])
}

/** What `mutation` returns. */
export interface Mutation<I, R> {
  /** Runs the write: its result, or `undefined` when it failed (the error is in `error`). */
  run(input: I): Promise<R | undefined>
  /** Whether a write is running. */
  readonly pending: ReadonlySignal<boolean>
  /** What the last write threw; `undefined` while one runs and after one that worked. */
  readonly error: ReadonlySignal<unknown>
  /** The last write's result. */
  readonly data: ReadonlySignal<R | undefined>
}

/**
 * A write to the server with its state, an optimistic update undone when it fails (each write undoes only its own
 * change, even with others on the page), and the resources it makes stale. One that worked also lets go of the pages
 * that client navigation fetched ahead of it.
 *   const save = mutation((todo: Todo) => api.save(todo), {
 *     optimistic: (todo) => todos.update((list) => list.map((t) => t.id === todo.id ? todo : t)),
 *     invalidate: [['todos']],
 *   })
 */
export function mutation<I, R>(
  write: (input: I) => Promise<R>,
  options: MutationOptions<I, R> = {},
): Mutation<I, R> {
  const running = signal(0)
  const error = signal<unknown>(undefined)
  const data = signal<R | undefined>(undefined)
  return {
    pending: computed(() => running.value > 0),
    error,
    data,
    async run(input) {
      const { optimistic, invalidate: stale } = options
      const layer: Layer | undefined =
        optimistic && isBrowser() ? { apply: () => optimistic(input), undo: [] } : undefined
      const refresh = (filters: readonly KeyFilter[] = [], anew?: boolean): Promise<unknown> =>
        Promise.all(filters.map((filter) => renew(filter, anew)))
      try {
        batch(() => {
          running.update((n) => n + 1)
          error.value = undefined
          if (layer) {
            layers.push(layer)
            apply(layer)
          }
        })
        const result = await write(input)
        dropPrefetched()
        // Saved, whatever goes wrong in what reads the result.
        if (layer) {
          layer.settled = true
          settle()
        }
        data.value = result
        await refresh(typeof stale === 'function' ? stale(result, input) : stale)
        return result
      } catch (e) {
        let mixed = false
        batch(() => {
          error.value = e
          // One that was saved stays.
          if (layer && !layer.settled) mixed = rollback(layer)
        })
        settle()
        // What the page shows is neither the old state nor the server's.
        if (mixed && typeof stale === 'object') await refresh(stale, true)
        else if (mixed && import.meta.env.DEV)
          console.warn(
            '[fyrqo] mutation: the server refused a write, and something else has changed what `optimistic` changed, so the page may show what was not saved. Give `invalidate` a list of keys: they are fetched again then.',
          )
        return undefined
      } finally {
        running.update((n) => n - 1)
      }
    },
  }
}
