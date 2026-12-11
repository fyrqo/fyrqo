import { ISR_KV_PREFIX, ISR_MAX_ENTRIES, ISR_MAX_HOSTS } from '#config/defaults'
import { type Bindings, kvCache } from '#data'
import type { IsrStore } from '#spec'
/**
 * Incremental regeneration (ISR): pages with `revalidate` are rendered once, cached, and served
 * from the cache. Older than `revalidate` seconds, the stale copy is still served (fast) while a
 * fresh one renders in the background. `revalidatePath()` drops a page so the next visit renders.
 */

/** A cached page. */
export interface CacheEntry {
  body: string
  status: number
  headers: [string, string][]
  /** When it was rendered (ms since epoch). */
  time: number
}

/**
 * Where cached pages live. The default keeps them in memory (per server instance). Implement
 * this over Redis, Cloudflare KV, a database... to share them between instances.
 */
export interface CacheStore {
  get(key: string): CacheEntry | undefined | Promise<CacheEntry | undefined>
  /** `ttl`: seconds the entry can still be served (fresh, then stale), for stores that expire. */
  set(key: string, entry: CacheEntry, options?: { ttl?: number }): void | Promise<void>
  delete(key: string): void | Promise<void>
  /** Optional: lets `revalidatePath('/blog')` also drop `/blog?page=2` and friends. */
  keys?(): Iterable<string> | Promise<Iterable<string>>
}

/** Whether a `Cache-Control` value forbids sharing the response (`private`, `no-store`; RFC 9111 §5.2.2). */
export function notShared(cacheControl: string | null | undefined): boolean {
  if (!cacheControl) return false
  return cacheControl.split(',').some((d) => {
    const name = d.split('=', 1)[0]?.trim().toLowerCase()
    return name === 'private' || name === 'no-store'
  })
}

/** An in-memory store holding up to `max` pages, least recently used dropped first. */
export function memoryCache(max: number = ISR_MAX_ENTRIES): CacheStore {
  const map = new Map<string, CacheEntry>()
  return {
    get(key) {
      const entry = map.get(key)
      if (entry) {
        map.delete(key)
        map.set(key, entry)
      }
      return entry
    },
    set(key, entry) {
      map.delete(key)
      map.set(key, entry)
      if (map.size > max) map.delete(map.keys().next().value as string)
    },
    delete(key) {
      map.delete(key)
    },
    keys: () => map.keys(),
  }
}

/**
 * The store `isr.store` names: `memory` (default) or `cloudflare-kv` (Workers KV, shared by
 * every isolate; keys under `isr.store.prefix`, `isr:` by default).
 */
export function isrStore(
  options: IsrStore | undefined,
  bindings: Bindings,
  max?: number,
): CacheStore {
  const driver = options?.driver ?? 'memory'
  if (driver === 'cloudflare-kv')
    // The entries are the server's own `CacheEntry`s, stored as JSON.
    return kvCache(bindings, options?.binding, {
      prefix: options?.prefix ?? ISR_KV_PREFIX,
    }) as unknown as CacheStore
  if (driver !== 'memory') throw new Error(`isr.store: unsupported driver "${driver}"`)
  return memoryCache(max)
}

/** Every app's store, so `revalidatePath` reaches them all. */
const stores = new Set<CacheStore>()
/**
 * Every app's renders on their way into its store, by cache key: `revalidatePath` reaches them too. A map holds
 * a page only while it renders, so it is as large as the renders running at once, never as the traffic so far.
 */
const rendering = new Set<Map<string, unknown>>()
/** Hosts pages were cached for: keys are `host + path`, so one host can't poison another's. */
const hosts = new Set<string>()

/**
 * Registers an app's store and its renders on their way (cache key → the render). A render stores its result
 * only while it is still the one `renders` holds for its key: `revalidatePath` takes it out.
 */
export function registerStore(store: CacheStore, renders: Map<string, unknown>): void {
  stores.add(store)
  rendering.add(renders)
}

/** Locales pages were cached for: a translated page's key ends in `#<locale>`. */
const locales = new Set<string>()

/**
 * The cache key of a URL: host, path and query string, and `#<locale>` for a translated app. The host is
 * remembered for `revalidatePath`, among at most `maxHosts` (`isr.maxHosts`).
 */
export function cacheKey(url: URL, locale?: string, maxHosts: number = ISR_MAX_HOSTS): string {
  if (!hosts.has(url.host)) {
    // Bounded: every distinct Host a client sends would otherwise stay in memory for good. The oldest
    // go first; stores with keys() still reach their pages in revalidatePath.
    for (const oldest of hosts) {
      if (hosts.size < maxHosts) break
      hosts.delete(oldest)
    }
    if (maxHosts > 0) hosts.add(url.host)
  }
  const key = url.host + url.pathname + url.search
  if (locale === undefined) return key
  locales.add(locale)
  return `${key}#${locale}`
}

/**
 * Drops the cached copy of `path` (and its query-string variants) for every host and locale, so the next
 * request renders it fresh. Call it after changing data, from an action or an endpoint: a render of the page
 * that is on its way when it is called read the data before, and is not cached.
 */
export async function revalidatePath(path: string): Promise<void> {
  // First, before anything is awaited: a render that began before this call read the page as it was. Taken out
  // here, it no longer stores its result, and a request from now on starts a render of its own.
  for (const renders of rendering)
    for (const key of [...renders.keys()]) if (cachedPath(key, path)) renders.delete(key)
  for (const store of stores) {
    for (const host of hosts) {
      await store.delete(host + path)
      for (const locale of locales) {
        await store.delete(`${host}${path}#${locale}`)
        await store.delete(`${host}${localized(path, locale)}#${locale}`)
      }
    }
    if (!store.keys) continue
    for (const key of [...(await store.keys())]) if (cachedPath(key, path)) await store.delete(key)
  }
}

/** `path` under a locale's prefix: `/blog` → `/es/blog`, `/` → `/es`. */
const localized = (path: string, locale: string): string =>
  path === '/' ? `/${locale}` : `/${locale}${path}`

/**
 * Whether a cache key (`host + path + query`, then `#<locale>` for a translated page) holds `path` or one of its
 * query-string variants, in any locale: `/es/blog#es` holds `/blog`.
 */
export function cachedPath(key: string, path: string): boolean {
  const at = key.indexOf('/')
  // A URL's path and query never hold `#`, so what follows it is the locale.
  const [url = '', locale] = (at === -1 ? key : key.slice(at)).split('#')
  const holds = (p: string) => url === p || url.startsWith(`${p}?`)
  return holds(path) || (locale !== undefined && holds(localized(path, locale)))
}

/** Runs `task` after the response, keeping serverless platforms alive until it's done. */
export function waitUntil(platform: unknown, task: Promise<unknown>): void {
  const p = platform as
    | {
        waitUntil?: (t: Promise<unknown>) => void
        ctx?: { waitUntil?: (t: Promise<unknown>) => void }
        context?: { waitUntil?: (t: Promise<unknown>) => void }
      }
    | undefined
  const fn =
    p?.waitUntil ?? p?.ctx?.waitUntil?.bind(p.ctx) ?? p?.context?.waitUntil?.bind(p.context)
  if (fn) fn.call(p, task)
}
