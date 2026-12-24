import { NAVIGATION_KEY } from '#config/keys'
import { currentScope, effect, type Signal, signal } from '#core'
import { listen } from './listen.ts'
import { defineStore, type PersistOptions, type Store, useStore } from './store.ts'

/**
 * A single persisted value shared across the page (and tabs, with `sync`).
 *   const theme = persisted('theme', 'system')
 */
export function persisted<T>(
  key: string,
  initial: T,
  options: Omit<PersistOptions<{ value: Signal<T> }>, 'key' | 'pick' | 'omit'> = {},
): Signal<T> {
  return persistedStore(key, initial, options).value
}

/** The store of a `persisted` value. `handoff: false`: what the server had is not sent to the browser. */
export function persistedStore<T>(
  key: string,
  initial: T,
  options: Omit<PersistOptions<{ value: Signal<T> }>, 'key' | 'pick' | 'omit'>,
  handoff?: false,
): Store<{ value: Signal<T> }> {
  // useStore already shares instances by id in the current request or browser.
  return useStore(
    defineStore(`persisted:${key}`, () => ({ value: signal(initial) }), {
      persist: { key, ...options },
      ...(handoff === false && { handoff }),
    }),
  )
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
  listen(globalThis, 'popstate', () => {
    // On the way out of an overlay's history entry the router gives the one under it the page's address. An island that
    // started before the router is told of the step first: it reads the address when that is done.
    const router: { entry?: { fyrqoLayer?: number } | null } | undefined = Reflect.get(
      globalThis,
      NAVIGATION_KEY,
    )
    if (router?.entry?.fyrqoLayer) setTimeout(sync)
    else sync()
  })
  listen(document, 'fyrqo:navigate-end', sync)
  return s
}
