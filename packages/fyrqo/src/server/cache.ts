import { CACHE_KV_PREFIX, CACHE_MAX_ENTRIES, CACHE_MAX_HOSTS } from '#config/defaults'
import { hasMethods } from '#config/guards'
import { canonicalPath, escapedPath } from '#config/paths'
import { type Bindings, kvCache } from '#data'
import type { CacheStoreOptions } from '#spec'
import type { Writing } from './cache-io.ts'
import { shelfOf } from './shelf.ts'
/**
 * The response cache: pages and GET endpoints with `revalidate` are rendered once, cached, and served from the
 * cache. Past `after` seconds, the stale copy is still served (fast) while a fresh one renders in the background.
 * `revalidatePath()` and `revalidateTag()` drop copies so the next request renders.
 */

/** A cached response. */
export interface CacheEntry {
  body: string
  status: number
  headers: [string, string][]
  /** When it was rendered (ms since epoch). */
  time: number
}

/**
 * Where cached responses live. The default keeps them in memory (per server instance). Implement
 * this over Redis, Cloudflare KV, a database... to share them between instances (`app.cache.store`).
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

/** Textual bodies only: a cached copy is kept as text, which would garble an image or a download. */
export function textual(contentType: string | null): boolean {
  if (!contentType) return true
  const t = contentType.toLowerCase()
  return t.startsWith('text/') || /json|xml|javascript|ecmascript/.test(t)
}

/** The methods every `CacheStore` has. */
export const CACHE_STORE_METHODS = ['get', 'set', 'delete'] as const

/** Whether a value is a `CacheStore` (an object with its methods), not the options naming a driver. */
export function isCacheStore(value: unknown): value is CacheStore {
  return hasMethods(value, ...CACHE_STORE_METHODS)
}

/** An in-memory store holding up to `max` responses, least recently used dropped first. */
export function memoryCache(max: number = CACHE_MAX_ENTRIES): CacheStore {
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
 * The store `app.cache.store` names: `memory` (default) or `cloudflare-kv` (Workers KV, shared by every isolate;
 * keys under `prefix`, `cache:` by default), or the app's own `CacheStore`.
 */
export function cacheStore(
  options: CacheStoreOptions | CacheStore | undefined,
  bindings: Bindings,
  max?: number,
): CacheStore {
  if (isCacheStore(options)) return options
  const driver = options?.driver ?? 'memory'
  if (driver === 'cloudflare-kv')
    // The entries are the server's own `CacheEntry`s, stored as JSON.
    return kvCache<CacheEntry>(bindings, options?.binding, {
      prefix: options?.prefix ?? CACHE_KV_PREFIX,
    })
  if (driver !== 'memory') throw new Error(`cache.store: unsupported driver "${driver}"`)
  return memoryCache(max)
}

/** What `revalidatePath` and `revalidateTag` reach of one app's cache. */
export interface AppCache {
  store: CacheStore
  /** What each of its keys starts with: the build the copies belong to. */
  prefix: string
  /** The renders on their way into the store, by cache key: an invalidation takes a render out. */
  renders: Map<string, { tags: readonly string[] }>
  /** The copies on their way into the store, by cache key: an invalidation drops their `entry`. */
  writes: Map<string, Writing>
  /** The tags of each cached key (`revalidate.tags`), this instance's. */
  tagged: Map<string, readonly string[]>
  /**
   * `revalidateTag(tag)` was called now: from here on this instance takes older copies with the tag for missing, also
   * those `tagged` does not know (a store may hold more copies than that, or copies of other instances).
   */
  changed(tag: string): void
  /**
   * By cache key, for copies that could not be shared: until when none is tried for, and whether a visitor's own answer
   * has ended such a wait before (`tried`).
   */
  uncacheable: Map<string, { until: number; tried: boolean }>
  /** Copies the build rendered (`prerender` with `revalidate`), by path, until first used or invalidated. */
  seed: Map<string, CacheEntry>
  /** `app.cdn`: drops the CDN's copies of these tags too (never throws: a failure is logged). */
  purge?: ((tags: readonly string[]) => Promise<void>) | undefined
  /** With `i18n.translatePaths`: a page's address as `locale` spells it, or back. */
  spell?: Spell | undefined
  /** The `revalidate.query` lists of the app's routes: what a copy can be counted by. */
  queries: () => readonly (readonly string[])[]
}

/**
 * The query string with the parameters `names` alone, in their order and in one spelling, whatever the visitor sent. The
 * values of a repeated one stay in the order they came in. The Rust runtime makes the same (`Url::named`).
 */
export function namedQuery(search: string, names: readonly string[]): string {
  const sent = new URLSearchParams(search)
  const kept = new URLSearchParams()
  for (const name of new Set(names)) for (const value of sent.getAll(name)) kept.append(name, value)
  return kept.size > 0 ? `?${kept}` : ''
}

/** `/news` → `/noticias` in `es`; with `back`, `/noticias` → `/news`. */
export type Spell = (path: string, locale: string, back?: boolean) => string

/** Every app's cache, so `revalidatePath` and `revalidateTag` reach them all. */
const apps = new Set<AppCache>()
/** Hosts pages were cached for: keys are `host + path`, so one host can't poison another's. */
const hosts = new Set<string>()

/**
 * Registers an app's cache. A render stores its result only while it is still the one `renders` holds for its
 * key: an invalidation takes it out.
 */
export function registerCache(cache: AppCache): void {
  apps.add(cache)
}

/** Locales pages were cached for: a translated page's key ends in `#<locale>`. */
const locales = new Set<string>()
/** Types endpoint copies were cached in besides JSON (`codecs`, RFC 0031 §6): such a key ends in ` <type>`. */
const variants = new Set<string>()

/**
 * The key of an endpoint's copy written in `type` by `Accept` (`codecs`): JSON's is `key` itself, as without codecs;
 * another type's ends in ` <type>` (a URL's path and query never hold a space).
 */
export function variantKey(key: string, type: string | undefined): string {
  if (type === undefined || type === 'application/json') return key
  variants.add(type)
  return `${key} ${type}`
}

/**
 * The cache key of a URL: host, path and query string, and `#<locale>` for a translated app. The host is
 * remembered for `revalidatePath`, among at most `maxHosts` (`app.cache.maxHosts`). An endpoint's answer is keyed
 * `GET <key>`, apart from a page at the same URL.
 */
export function cacheKey(url: URL, locale?: string, maxHosts: number = CACHE_MAX_HOSTS): string {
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

/** Tells the other workers of this machine what to drop; none until the server has several (`joinWorkers`). */
let others: ((what: 'path' | 'tag', name: string) => Promise<void>) | undefined

/** Has the other workers of this machine told, through `tell`, of every path and tag revalidated here. */
export function tellWorkers(tell: typeof others): void {
  others = tell
}

/**
 * Drops the cached copy of `path` (and its query-string variants) for every host and locale, so the next
 * request renders it fresh. Call it after changing data, from an action or an endpoint: a render of the page
 * that is on its way when it is called read the data before, and is not cached. With several workers on this machine
 * (`server.workers`), each drops its copy.
 */
export async function revalidatePath(path: string): Promise<void> {
  await Promise.all([dropPath(path), others?.('path', path)])
}

/**
 * A path with a query names one copy. A route with `revalidate.query` keeps it under the parameters it counts: these
 * addresses, for the lists of the app.
 */
function countedPaths(app: AppCache, path: string): string[] {
  const at = path.indexOf('?')
  if (at < 0) return []
  const own = app.queries().map((names) => path.slice(0, at) + namedQuery(path.slice(at), names))
  return [...new Set(own)].filter((counted) => counted !== path)
}

/** Whether a key of `app` holds the page at `path`, or one of its `counted` addresses. */
const holder =
  (app: AppCache, path: string, counted: readonly string[]) =>
  (key: string): boolean =>
    cachedPath(key, path, app.spell) || counted.some((own) => cachedPath(key, own, app.spell, true))

/** `revalidatePath` in this process. */
export async function dropPath(written: string): Promise<void> {
  // As the keys have it: `/café/` is `/caf%C3%A9` there.
  const path = written.replace(/^[^?]*/, (page) => canonicalPath(escapedPath(page), 'ignore'))
  // First, before anything is awaited: a render that began before this call read the page as it was. Taken out
  // here, it no longer stores its result, and a request from now on starts a render of its own.
  for (const app of apps) {
    const holds = holder(app, path, countedPaths(app, path))
    for (const key of [...app.renders.keys()]) if (holds(key)) app.renders.delete(key)
    for (const [key, copy] of app.writes) if (holds(key)) copy.entry = undefined
    app.seed.clear()
  }
  for (const app of apps) {
    const { store, prefix, spell } = app
    const counted = countedPaths(app, path)
    const holds = holder(app, path, counted)
    // An endpoint's copies in each type besides JSON too (`codecs`).
    const ends = ['', ...[...variants].map((t) => ` ${t}`)]
    for (const host of hosts)
      for (const at of ['', 'GET '])
        for (const end of at ? ends : [''])
          for (const page of [path, ...counted]) {
            await store.delete(prefix + at + host + page + end)
            for (const locale of locales) {
              const local = spell ? spelled(page, locale, spell) : page
              for (const own of new Set([page, local]))
                for (const address of [own, localized(own, locale)])
                  await store.delete(`${prefix}${at}${host}${address}#${locale}${end}`)
            }
          }
    for (const key of app.uncacheable.keys()) if (holds(key)) app.uncacheable.delete(key)
    for (const key of [...app.tagged.keys()]) if (holds(key)) app.tagged.delete(key)
    if (!store.keys) continue
    for (const key of [...(await store.keys())]) if (holds(key)) await store.delete(key)
  }
  // Last: until the stores have lost a copy, a request could put it there again.
  for (const app of apps) shelfOf()?.drop(holder(app, path, countedPaths(app, path)))
}

/**
 * Drops every cached copy whose route lists `tag` in `revalidate.tags`, in every app this instance serves, so
 * the next request renders it fresh. A render of such a copy on its way when it is called is not cached. This
 * instance serves no older copy from then on, however many its store holds, and neither do the other workers of its
 * machine. Other servers that share the store go on with the copies this one never saw. With `app.cdn`, the host's
 * CDN drops its copies of the tag too (a failed purge is logged, not thrown).
 */
export async function revalidateTag(tag: string): Promise<void> {
  await Promise.all([dropTag(tag), others?.('tag', tag)])
  // Last: a CDN asks again at once, and any worker may answer.
  for (const app of apps) if (app.purge) await app.purge([tag])
}

/** `revalidateTag` in this process. */
export async function dropTag(tag: string): Promise<void> {
  const drop: [AppCache, string[]][] = []
  for (const app of apps) {
    app.changed(tag)
    for (const [key, { tags }] of [...app.renders]) if (tags.includes(tag)) app.renders.delete(key)
    const keys = [...app.tagged].filter(([, tags]) => tags.includes(tag)).map(([key]) => key)
    for (const key of keys) {
      const copy = app.writes.get(key)
      if (copy) copy.entry = undefined
      app.uncacheable.delete(key)
      app.tagged.delete(key)
    }
    app.seed.clear()
    drop.push([app, keys])
  }
  for (const [app, keys] of drop) for (const key of keys) await app.store.delete(key)
  shelfOf()?.drop((_, tags) => tags.includes(tag))
}

/** `path` under a locale's prefix: `/blog` → `/es/blog`, `/` → `/es`. */
const localized = (path: string, locale: string): string =>
  path === '/' ? `/${locale}` : `/${locale}${path}`

/** `url` without its locale's prefix: `/es/blog?page=2` → `/blog?page=2`, `/es` → `/`. */
function unprefixed(url: string, locale: string): string {
  const rest = url.startsWith(`/${locale}`) ? url.slice(locale.length + 1) : url
  if (rest.startsWith('/')) return rest
  return rest === '' || rest.startsWith('?') ? `/${rest}` : url
}

/** The path before a query string in another spelling. */
const spelled = (url: string, locale: string, spell: Spell, back?: boolean): string =>
  url.replace(/^[^?]*/, (path) => spell(path, locale, back))

/**
 * Whether a cache key (its build, then `host + path + query`, then `#<locale>` for a translated page, then ` <type>`
 * for an endpoint's copy in a codec's type) holds `path` or one of its query-string variants, in any locale:
 * `/es/blog#es` holds `/blog`, and `/es/noticias#es` holds `/news` where `spell` says so. `alone`: `path` itself, and no
 * variant of it.
 */
export function cachedPath(key: string, path: string, spell?: Spell, alone = false): boolean {
  const at = key.indexOf('/')
  // A URL's path and query never hold `#` or a space: what follows `#` is the locale, and a space the type.
  const [own = ''] = (at === -1 ? key : key.slice(at)).split(' ')
  const [url = '', locale] = own.split('#')
  const holds = (own: string) => own === path || (!alone && own.startsWith(`${path}?`))
  if (locale === undefined) return holds(url)
  return [url, unprefixed(url, locale)].some(
    (own) => holds(own) || (spell !== undefined && holds(spelled(own, locale, spell, true))),
  )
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
