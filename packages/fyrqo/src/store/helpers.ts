import { currentScope, effect, onCleanup, type ReadonlySignal, type Signal, signal } from '#core'
import type { StorageDriver, StorageKind } from './drivers.ts'
import { type ReconcileOptions, reconciler } from './reconcile.ts'
import { defineStore, type PersistOptions, type StoreDefinition, useStore } from './store.ts'

const persistedDefs = new Map<string, StoreDefinition<{ value: Signal<unknown> }>>()

/**
 * A single persisted value shared across the page (and tabs, with `sync`).
 *   const theme = persisted('theme', 'system')
 */
export function persisted<T>(
  key: string,
  initial: T,
  options: Omit<PersistOptions<never>, 'key' | 'pick' | 'omit'> = {},
): Signal<T> {
  let def = persistedDefs.get(key)
  if (!def) {
    def = defineStore(`persisted:${key}`, () => ({ value: signal<unknown>(initial) }), {
      persist: { key, ...options },
    })
    persistedDefs.set(key, def)
  }
  return useStore(def).value as Signal<T>
}

const isBrowser = (): boolean => typeof location !== 'undefined' && !currentScope()

/**
 * A string signal mirrored to a URL query parameter (`?name=value`), using `history.replaceState`.
 * Back/forward and client navigation update it. On the server it holds `initial`.
 */
export function searchParam(name: string, initial = ''): Signal<string> {
  const read = (): string => new URLSearchParams(location.search).get(name) ?? initial
  const s = signal(isBrowser() ? read() : initial)
  if (!isBrowser()) return s
  effect(() => {
    const value = s.value
    const url = new URL(location.href)
    if (value === initial) url.searchParams.delete(name)
    else url.searchParams.set(name, value)
    if (url.href !== location.href) history.replaceState(history.state, '', url)
  })
  const sync = (): void => {
    s.value = read()
  }
  // Back and Forward, and the client router's navigations, which move to the next URL without a `popstate`:
  // its `navigate-end` comes once one has committed, at the URL it ended at (a cancelled one never ends).
  addEventListener('popstate', sync)
  document.addEventListener('fyrqo:navigate-end', sync)
  onCleanup(() => {
    removeEventListener('popstate', sync)
    document.removeEventListener('fyrqo:navigate-end', sync)
  })
  return s
}

/** What `resource` returns. */
export interface Resource<T> {
  /** The last value fetched: `initial` (or `undefined`) until the first one arrives. */
  readonly data: ReadonlySignal<T | undefined>
  /** What the last fetch threw; `undefined` while one runs and after one that worked. */
  readonly error: ReadonlySignal<unknown>
  /** Whether a fetch is running. */
  readonly loading: ReadonlySignal<boolean>
  /** Fetches again; resolves when done. */
  refetch(): Promise<void>
}

/** Who fetches for the data under one `cacheKey`: the latest fetch started by any of its resources. */
interface Owner {
  run: number
  error: Signal<unknown>
  loading: Signal<boolean>
}
const owners = new Map<string, Owner>()

/** Options of `resource`. */
export interface ResourceOptions<T> {
  /** The value of `data` before the first fetch ends, and during server rendering. */
  initial?: T
  /**
   * Cache the last result under this key so revisits render instantly (stale-while-revalidate). Resources with one
   * key on a page are one data set: they share `data`, `loading` and `error`, and the latest fetch any of them
   * started is the one that sets them, so an older answer arriving later can't replace a newer one.
   */
  cacheKey?: string
  /** Where the cached result is kept. Used with `cacheKey`. Default `'session'`. */
  storage?: StorageKind | StorageDriver
  /**
   * A result keeps the objects of the last one that didn't change, so an equal answer updates nothing (RFC 0016).
   * `key` names the field that identifies array items (default `'id'`); `false` sets results as they come.
   * Default `true`.
   */
  reconcile?: boolean | ReconcileOptions
}

/**
 * Async data with loading/error state. In the browser it starts fetching immediately; during server
 * rendering it stays at `initial` (load server data with a route `loader` instead).
 */
export function resource<T>(
  fetcher: () => Promise<T>,
  options: ResourceOptions<T> = {},
): Resource<T> {
  const cache = options.cacheKey
    ? persisted<T | undefined>(`resource:${options.cacheKey}`, options.initial, {
        storage: options.storage ?? 'session',
        sync: false,
      })
    : null
  const data = cache ?? signal<T | undefined>(options.initial)
  // The cached value is the page's (`persisted` shares it by key), so who may set it is too. On the server the
  // cache is per request, and so is this.
  const key = options.cacheKey && isBrowser() ? options.cacheKey : ''
  const own: Owner = owners.get(key) ?? {
    run: 0,
    error: signal<unknown>(undefined),
    loading: signal(false),
  }
  if (key) owners.set(key, own)
  const { error, loading } = own
  const merge = reconciler(options.reconcile)
  const refetch = async (): Promise<void> => {
    const id = ++own.run
    loading.value = true
    error.value = undefined
    try {
      const value = await fetcher()
      if (id === own.run) data.value = merge(data.peek(), value)
    } catch (e) {
      if (id === own.run) error.value = e
    } finally {
      if (id === own.run) loading.value = false
    }
  }
  if (isBrowser()) void refetch()
  return { data, error, loading, refetch }
}
