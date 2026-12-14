import { currentScope, effect, onCleanup, type Signal, signal } from '#core'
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

/** In a browser, outside a server request's scope. */
export const isBrowser = (): boolean => typeof location !== 'undefined' && !currentScope()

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
