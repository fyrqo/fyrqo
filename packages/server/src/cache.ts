import { ISR_MAX_ENTRIES } from '@fyrqo/config/defaults'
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
  set(key: string, entry: CacheEntry): void | Promise<void>
  delete(key: string): void | Promise<void>
  /** Optional: lets `revalidatePath('/blog')` also drop `/blog?page=2` and friends. */
  keys?(): Iterable<string> | Promise<Iterable<string>>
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

/** Every app's store, so `revalidatePath` reaches them all. */
const stores = new Set<CacheStore>()
/** Hosts pages were cached for: keys are `host + path`, so one host can't poison another's. */
const hosts = new Set<string>()

export function registerStore(store: CacheStore): void {
  stores.add(store)
}

/** The cache key of a URL: host, path and query string. */
export function cacheKey(url: URL): string {
  hosts.add(url.host)
  return url.host + url.pathname + url.search
}

/**
 * Drops the cached copy of `path` (and its query-string variants) for every host, so the next
 * request renders it fresh. Call it after changing data, from an action or an endpoint.
 */
export async function revalidatePath(path: string): Promise<void> {
  for (const store of stores) {
    for (const host of hosts) await store.delete(host + path)
    if (!store.keys) continue
    for (const key of [...(await store.keys())]) {
      const at = key.indexOf('/')
      const rest = at === -1 ? key : key.slice(at)
      if (rest === path || rest.startsWith(`${path}?`)) await store.delete(key)
    }
  }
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
