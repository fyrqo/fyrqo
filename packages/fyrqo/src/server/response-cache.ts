import type { ISR_STATES } from '#config/defaults'
import { CACHE_STATE_HEADER } from '#config/defaults'
import { STORES_KEY, URL_KEY } from '#config/keys'
import { derivedCacheControl, type RequestContext, type RevalidateRule } from '#router'
import {
  type AppCache,
  type CacheEntry,
  type CacheStore,
  cacheKey,
  notShared,
  registerCache,
  variantKey,
  waitUntil,
} from './cache.ts'
import { withHeaders } from './responses.ts'
import { runInRequest } from './runtime.ts'

/** One app's response cache: what `createHandler` makes it with. */
export interface ResponseCacheOptions {
  store: CacheStore
  /** Bounds the tags and the `every` timers, as the store bounds its entries (`app.cache.maxEntries`). */
  maxEntries: number
  maxHosts: number | undefined
  /** A translated app keys each copy by its locale too. */
  translated: boolean
  /** Copies the build rendered, by path (`prerender` with `revalidate`). */
  seed: Record<string, CacheEntry> | undefined
  /** Reports a background render that failed. */
  report: (error: unknown, ctx: RequestContext, key: string) => void
  /** A response the handler holds whole, so it can tag it for conditional requests. */
  buffered: (body: string, init: ResponseInit) => Response
  /** `app.cdn`: `revalidateTag()` purges the CDN's copies of a tag too. */
  purge?: ((tags: readonly string[]) => Promise<void>) | undefined
}

/** A route answered from the cache: its rule, its own `Cache-Control`, and how it renders. */
export interface CachedRoute {
  rule: RevalidateRule
  /** `export const cache`, which wins over the header the rule derives. */
  cacheControl: string | undefined
  /** An endpoint's answer, keyed apart from a page at the same URL. */
  endpoint: boolean
  /**
   * The type an endpoint's data is written in for this request (`codecs`, by `Accept`): its copy is kept apart from
   * the others. `undefined` without codecs.
   */
  type?: string
  /** Renders the shared copy, without the visitor (no cookie, no `locals`). */
  render: () => Promise<Response>
  /** Renders for this visitor alone, when no copy can be stored. */
  alone: () => Promise<Response>
}

type State = (typeof ISR_STATES)[number]

/** A timer the host keeps (`fyrqo/serve`): runs `run` after `ms`, and gives back how to cancel it. */
type Timer = (ms: number, run: () => void) => () => void

/** The host's timer, when it keeps time; serverless hosts don't. */
function timerOf(platform: unknown): Timer | undefined {
  if (typeof platform !== 'object' || platform === null) return undefined
  const p: { timer?: unknown } = platform
  const timer = p.timer
  return typeof timer === 'function'
    ? (ms, run) => {
        const cancel: unknown = timer(ms, run)
        return typeof cancel === 'function' ? () => void cancel() : () => {}
      }
    : undefined
}

/** Textual bodies only: a cached copy is kept as text, which would garble an image or a download. */
export function textual(contentType: string | null): boolean {
  if (!contentType) return true
  const t = contentType.toLowerCase()
  return t.startsWith('text/') || /json|xml|javascript|ecmascript/.test(t)
}

/** Drops the oldest entry of a map past `max`. */
function bound<K, V>(map: Map<K, V>, max: number, drop?: (value: V) => void): void {
  for (const [k, v] of map) {
    if (map.size <= max) return
    map.delete(k)
    drop?.(v)
  }
}

/** What the functions below share of one app's cache. */
interface CacheState {
  store: CacheStore
  regenerating: Map<string, Promise<CacheEntry | null>>
  writing: Map<string, Promise<void>>
  seed: Map<string, CacheEntry>
}

/** Stores `entry` for `key` while render `running` is still the one on its way for it. */
async function writeCopy(
  s: CacheState,
  key: string,
  running: Promise<CacheEntry | null> | undefined,
  entry: CacheEntry,
  rule: RevalidateRule,
): Promise<void> {
  const before = s.writing.get(key)
  const ttl = rule.fresh + rule.stale
  const done = (async () => {
    // An earlier render's write, invalidated while the store answered: its delete goes first.
    if (before) {
      await before
      if (s.regenerating.get(key) !== running) return
    }
    // Kept while it can still be served: fresh, then stale while it regenerates.
    await s.store.set(key, entry, Number.isFinite(ttl) ? { ttl } : undefined)
    // Invalidated while a store that answers later was writing: what it dropped does not come back.
    if (s.regenerating.get(key) !== running) await s.store.delete(key)
  })()
  // The next write waits for this one whether it worked or not; this render's own visitor sees its error.
  const settled = done.then(
    () => {},
    () => {},
  )
  s.writing.set(key, settled)
  try {
    await done
  } finally {
    if (s.writing.get(key) === settled) s.writing.delete(key)
  }
}

/**
 * The build's copy of this URL (`GET <path>` for an endpoint), once: the store keeps it from then on, and an
 * invalidation drops it.
 */
async function seeded(
  s: CacheState,
  key: string,
  ctx: RequestContext,
  route: CachedRoute,
): Promise<CacheEntry | undefined> {
  if (s.seed.size === 0 || ctx.url.search !== '') return undefined
  const path = route.endpoint ? `GET ${ctx.url.pathname}` : ctx.url.pathname
  // The build's copy is JSON's: a copy in a codec's type is rendered for the first request that asks for it.
  if (variantKey(path, route.type) !== path) return undefined
  const entry = s.seed.get(path)
  if (!entry) return undefined
  s.seed.delete(path)
  const ttl = route.rule.fresh + route.rule.stale - (Date.now() - entry.time) / 1000
  if (ttl > 0) await s.store.set(key, entry, Number.isFinite(ttl) ? { ttl } : undefined)
  return entry
}

/**
 * The response cache of one app: HIT while fresh; past `after`, STALE (served at once, refreshed behind) within
 * `stale`, else MISS (rendered fresh for this request, one render however many requests wait). Stores that don't
 * expire keep old copies: their age decides, not the store. With `every`, a timer the host keeps refreshes each
 * copy in the background.
 */
export function responseCache(o: ResponseCacheOptions): {
  serve(route: CachedRoute, ctx: RequestContext, requestHeaders: Headers): Promise<Response>
} {
  const { store } = o
  /**
   * Copies regenerating right now: one render per copy, however many requests arrive. An invalidation takes a
   * copy's render out: it began before the change, so it is not stored, and the next request renders anew.
   */
  const regenerating = new Map<string, Promise<CacheEntry | null>>()
  const tagged = new Map<string, readonly string[]>()
  const uncacheable = new Map<string, number>()
  function rememberTags(key: string, route: CachedRoute) {
    if (!route.rule.tags.length) return
    tagged.delete(key)
    tagged.set(key, route.rule.tags)
    bound(tagged, o.maxEntries)
  }
  const seed = new Map(Object.entries(o.seed ?? {}))
  const cache: AppCache = {
    store,
    renders: regenerating,
    tagged,
    uncacheable,
    seed,
    purge: o.purge,
  }
  registerCache(cache)
  /**
   * The write to the store on its way for a copy, with the delete that follows it when an invalidation came
   * meanwhile. The next write of that copy waits for it: an earlier render's late answer then cannot delete the
   * newer copy, or land after it, whatever the store does first (make a write visible or acknowledge it).
   */
  const writing = new Map<string, Promise<void>>()
  /** The `every` timers, by cache key. */
  const timers = new Map<string, () => void>()
  const state: CacheState = { store, regenerating, writing, seed }

  /** Refreshes `key` on the host's timer, `every` seconds from now; nothing on a host without timers. */
  function arm(key: string, route: CachedRoute, ctx: RequestContext): void {
    const every = route.rule.every
    const timer = timerOf(ctx.platform)
    if (every === undefined || !timer || timers.has(key)) return
    const cancel = timer(every * 1000, () => {
      timers.delete(key)
      regenerate(key, route, ctx).catch((e) => o.report(e, ctx, key))
    })
    timers.set(key, cancel)
    bound(timers, o.maxEntries, (c) => c())
  }

  /** Renders a copy into the cache, or `null` if it must not be stored. */
  function regenerate(
    key: string,
    route: CachedRoute,
    ctx: RequestContext,
  ): Promise<CacheEntry | null> {
    let running = regenerating.get(key)
    if (running) return running
    rememberTags(key, route)
    running = (async () => {
      // Both cold fills and background refreshes get independent request stores.
      const data = new Map<unknown, unknown>()
      data.set(URL_KEY, new URL(ctx.request.url))
      data.set(STORES_KEY, new Map())
      const res = await runInRequest({ data }, route.render)
      // Only successful, non-personal answers are shared between visitors: no cookie, and no `private` or
      // `no-store` from the route or its loaders; and text, which is how a copy is kept.
      if (
        res.status !== 200 ||
        res.headers.has('set-cookie') ||
        notShared(res.headers.get('cache-control')) ||
        !textual(res.headers.get('content-type'))
      ) {
        if (res.status === 200 && regenerating.get(key) === running) {
          uncacheable.set(key, Date.now() + route.rule.fresh * 1000)
          bound(uncacheable, o.maxEntries)
        }
        void res.body?.cancel().catch(() => {})
        return null
      }
      uncacheable.delete(key)
      const entry: CacheEntry = {
        body: await res.text(),
        status: res.status,
        headers: [...res.headers].filter(([k]) => k !== 'cache-control'),
        time: Date.now(),
      }
      // Invalidated while it rendered: its visitors asked before the change and get this copy, the cache
      // does not. Checked in the same step as the write, so no invalidation fits between the two.
      if (regenerating.get(key) !== running) return entry
      await writeCopy(state, key, running, entry, route.rule)
      arm(key, route, ctx)
      return entry
    })().finally(() => {
      // Not the render a later request started for the same copy after an invalidation.
      if (regenerating.get(key) === running) regenerating.delete(key)
    })
    regenerating.set(key, running)
    return running
  }

  return {
    async serve(route, ctx, requestHeaders) {
      // The host is part of the key: a request with a forged `Host` header can't fill the cache with a page
      // whose links point elsewhere and have it served to everyone. Translated: one entry per locale (`query`
      // and `none` routing serve them at one URL).
      const url = cacheKey(ctx.url, o.translated ? ctx.locale : undefined, o.maxHosts)
      const key = route.endpoint ? variantKey(`GET ${url}`, route.type) : url
      const { rule } = route
      const send = (entry: CacheEntry, state: State): Response => {
        const headers = new Headers(entry.headers)
        headers.set(CACHE_STATE_HEADER, state)
        headers.set('age', String(Math.max(0, Math.floor((Date.now() - entry.time) / 1000))))
        // CDNs (Vercel, Netlify, Cloudflare...) keep a copy at the edge with the same rules.
        headers.set('cache-control', route.cacheControl ?? derivedCacheControl(rule))
        return withHeaders(
          o.buffered(entry.body, { status: entry.status, headers }),
          requestHeaders,
        )
      }
      const entry = (await store.get(key)) ?? (await seeded(state, key, ctx, route))
      if (entry) rememberTags(key, route)
      else if ((uncacheable.get(key) ?? 0) > Date.now()) return route.alone()
      const age = entry ? Date.now() - entry.time : Number.POSITIVE_INFINITY
      if (entry && age < rule.fresh * 1000) {
        // A copy the build made, or another instance stored: this instance's timer takes it over.
        arm(key, route, ctx)
        return send(entry, 'HIT')
      }
      if (entry && age < (rule.fresh + rule.stale) * 1000) {
        const task = regenerate(key, route, ctx).catch((e) => o.report(e, ctx, key))
        waitUntil(ctx.platform, task)
        return send(entry, 'STALE')
      }
      const fresh = await regenerate(key, route, ctx)
      if (fresh) return send(fresh, 'MISS')
      // Not cacheable (an error, a cookie was set, a binary body): answered for this visitor alone.
      return route.alone()
    },
  }
}
