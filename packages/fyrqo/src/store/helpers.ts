import {
  currentScope,
  effect,
  onCleanup,
  type ReadonlySignal,
  type Signal,
  signal,
} from '@fyrqo/core'
import type { StorageDriver, StorageKind } from './drivers.ts'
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
 * Back/forward navigation updates it. On the server it holds `initial`.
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
  const onPop = (): void => {
    s.value = read()
  }
  addEventListener('popstate', onPop)
  onCleanup(() => removeEventListener('popstate', onPop))
  return s
}

export interface Resource<T> {
  readonly data: ReadonlySignal<T | undefined>
  readonly error: ReadonlySignal<unknown>
  readonly loading: ReadonlySignal<boolean>
  /** Fetches again; resolves when done. */
  refetch(): Promise<void>
}

export interface ResourceOptions<T> {
  initial?: T
  /** Cache the last result under this key so revisits render instantly (stale-while-revalidate). */
  cacheKey?: string
  storage?: StorageKind | StorageDriver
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
  const error = signal<unknown>(undefined)
  const loading = signal(false)
  let run = 0
  const refetch = async (): Promise<void> => {
    const id = ++run
    loading.value = true
    error.value = undefined
    try {
      const value = await fetcher()
      if (id === run) data.value = value
    } catch (e) {
      if (id === run) error.value = e
    } finally {
      if (id === run) loading.value = false
    }
  }
  if (isBrowser()) void refetch()
  return { data, error, loading, refetch }
}
