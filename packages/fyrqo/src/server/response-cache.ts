import type { ISR_STATES } from '#config/defaults'
import { CACHE_STATE_HEADER } from '#config/defaults'
import { STORES_KEY, URL_KEY } from '#config/keys'
import { isThenable } from '#core'
import type { RequestContext, RevalidateRule } from '#router'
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
import { cacheIo } from './cache-io.ts'
import { withHeaders } from './responses.ts'
import { runInRequest } from './runtime.ts'

/** One app's response cache: what `createHandler` makes it with. */
export interface ResponseCacheOptions {
  store: CacheStore
  /** The build the copies belong to: every key starts with it, so another build's copy is none of ours. */
  build: string | undefined
  /** `fyrqo dev`: every request gets the render production would keep, and nothing is kept. */
  dev: boolean
  /** Bounds the tags and the `every` timers, as the store bounds its entries (`app.cache.maxEntries`). */
  maxEntries: number
  maxHosts: number | undefined
  /** A translated app keys each copy by its locale too. */
  translated: boolean
  /** Copies the build rendered, by path (`prerender` with `revalidate`). */
  seed: Record<string, CacheEntry> | undefined
  /** Reports what failed behind an answer: a background render, the store. */
  report: (error: unknown, ctx: RequestContext, label: string) => void
  /** A response the handler holds whole, so it can tag it for conditional requests. */
  buffered: (body: string, init: ResponseInit) => Response
  /** `app.cdn`: `revalidateTag()` purges the CDN's copies of a tag too. */
  purge?: ((tags: readonly string[]) => Promise<void>) | undefined
}

/** A route answered from the cache: its rule, its own `Cache-Control`, and how it renders. */
export interface CachedRoute {
  rule: RevalidateRule
  /** What its answers say to the caches in front of the app. */
  cacheControl: string
  /** An endpoint's answer, keyed apart from a page at the same URL. */
  endpoint: boolean
  /**
   * The type an endpoint's data is written in for this request (`codecs`, by `Accept`): its copy is kept apart from
   * the others. `undefined` without codecs.
   */
  type?: string
  /** Renders the shared copy, without the visitor (no cookie, no `locals`); nothing when it takes one. */
  render: () => Promise<Response | undefined>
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

/** The headers of a copy: everything but its `Cache-Control`, which each answer gets from its route. */
const copyHeaders = (headers: Headers): [string, string][] =>
  [...headers].filter(([k]) => k !== 'cache-control')

/** Only successful, non-personal answers are shared between visitors: no cookie, and no `private` or `no-store` from
 * the route or its loaders; and text, which is how a copy is kept. */
const shareable = (res: Response): boolean =>
  res.status === 200 &&
  !res.headers.has('set-cookie') &&
  !notShared(res.headers.get('cache-control')) &&
  textual(res.headers.get('content-type'))

/** Where the build's copy of this URL is (`GET <path>` for an endpoint); nowhere with a query, or in a codec's type. */
function builtPath(route: CachedRoute, url: URL): string | undefined {
  if (url.search !== '') return undefined
  const path = route.endpoint ? `GET ${url.pathname}` : url.pathname
  return variantKey(path, route.type) === path ? path : undefined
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
  /**
   * Copies regenerating right now: one render per copy, however many requests arrive. An invalidation takes a
   * copy's render out: it began before the change, so it is not stored, and the next request renders anew.
   */
  const regenerating = new Map<string, Promise<CacheEntry | null>>()
  const tagged = new Map<string, readonly string[]>()
  const uncacheable = new Map<string, number>()
  /** The build's copies, until a newer one is there. They stay in memory: each instance has them all. */
  const seed = new Map(Object.entries(o.seed ?? {}))
  const io = cacheIo(o.store, o.maxEntries, o.report)
  const prefix = o.build ? `${o.build}:` : ''
  const cache: AppCache = {
    store: o.store,
    prefix,
    renders: regenerating,
    writes: io.writes,
    tagged,
    uncacheable,
    seed,
    purge: o.purge,
  }
  registerCache(cache)
  /** The `every` timers, by cache key. */
  const timers = new Map<string, () => void>()

  function rememberTags(key: string, route: CachedRoute) {
    if (!route.rule.tags.length) return
    tagged.delete(key)
    tagged.set(key, route.rule.tags)
    bound(tagged, o.maxEntries)
  }

  /** Renders a copy nobody waits for. When that fails, the copy there is stays, and who began the render reports it. */
  function refresh(key: string, route: CachedRoute, ctx: RequestContext): Promise<unknown> {
    const joins = regenerating.has(key)
    return regenerate(key, route, ctx).catch((e) => {
      if (!joins) o.report(e, ctx, `regenerating ${key.slice(prefix.length)} failed`)
    })
  }

  /** Refreshes `key` on the host's timer, `every` seconds from now; nothing on a host without timers. */
  function arm(key: string, route: CachedRoute, ctx: RequestContext): void {
    const every = route.rule.every
    const timer = timerOf(ctx.platform)
    if (every === undefined || !timer || timers.has(key)) return
    const cancel = timer(every * 1000, () => {
      timers.delete(key)
      void refresh(key, route, ctx)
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
      if (!res || !shareable(res)) {
        if ((!res || res.status === 200) && regenerating.get(key) === running) {
          uncacheable.set(key, Date.now() + route.rule.fresh * 1000)
          bound(uncacheable, o.maxEntries)
        }
        void res?.body?.cancel().catch(() => {})
        return null
      }
      uncacheable.delete(key)
      const entry: CacheEntry = {
        body: await res.text(),
        status: res.status,
        headers: copyHeaders(res.headers),
        time: Date.now(),
      }
      // Invalidated while it rendered: its visitors asked before the change and get this copy, the cache
      // does not. Checked in the same step as the write, so no invalidation fits between the two.
      if (o.dev || regenerating.get(key) !== running) return entry
      const built = builtPath(route, ctx.url)
      if (built) seed.delete(built)
      // Kept while it can still be served: fresh, then stale while it regenerates.
      io.write(key, entry, route.rule.fresh + route.rule.stale, ctx)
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
      const key = prefix + (route.endpoint ? variantKey(`GET ${url}`, route.type) : url)
      const { rule } = route
      const send = (entry: CacheEntry, state?: State): Response => {
        const headers = new Headers(entry.headers)
        if (state) {
          headers.set(CACHE_STATE_HEADER, state)
          headers.set('age', String(Math.max(0, Math.floor((Date.now() - entry.time) / 1000))))
        }
        headers.set('cache-control', route.cacheControl)
        return withHeaders(
          o.buffered(entry.body, { status: entry.status, headers }),
          requestHeaders,
        )
      }
      if (o.dev) {
        const made = await regenerate(key, route, ctx)
        return made ? send(made) : route.alone()
      }
      const read = io.read(key, ctx)
      const stored = isThenable(read) ? await read : read
      const built = seed.size > 0 ? builtPath(route, ctx.url) : undefined
      if (stored && built) seed.delete(built)
      const entry = stored ?? (built ? seed.get(built) : undefined)
      const age = entry ? Date.now() - entry.time : Number.POSITIVE_INFINITY
      if (entry && age < (rule.fresh + rule.stale) * 1000) {
        rememberTags(key, route)
        if (age < rule.fresh * 1000) {
          // A copy the build made, or another instance stored: this instance's timer takes it over.
          arm(key, route, ctx)
          return send(entry, 'HIT')
        }
        waitUntil(ctx.platform, refresh(key, route, ctx))
        return send(entry, 'STALE')
      }
      if ((uncacheable.get(key) ?? 0) > Date.now()) return route.alone()
      const joins = regenerating.has(key)
      const render = regenerate(key, route, ctx)
      // It goes on for the others and the cache when the route's `timeout` answers this request. The request still
      // reports what fails, so the host's task never does.
      const task = render.catch(() => null)
      if (!joins) waitUntil(ctx.platform, task)
      const fresh = await render
      if (fresh) return send(fresh, 'MISS')
      // Not cacheable (an error, a cookie was set, a binary body): answered for this visitor alone.
      return route.alone()
    },
  }
}
