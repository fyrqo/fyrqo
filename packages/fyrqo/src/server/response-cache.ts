import type { ISR_STATES } from '#config/defaults'
import { CACHE_STATE_HEADER, CACHE_UNSHARED_TIME, SHARED_RUN_TIMEOUT } from '#config/defaults'
import { notShared } from '#config/http'
import { I18N_KEY, STORES_KEY, URL_KEY, WAIT_UNTIL_KEY } from '#config/keys'
import { LOST, SharedRun, shared } from '#config/shared-run'
import { isThenable } from '#core'
import type { RequestContext, RevalidateRule } from '#router'
import { isAnswer } from '#router/answers'
import {
  type AppCache,
  type CacheEntry,
  type CacheStore,
  cacheKey,
  registerCache,
  type Spell,
  textual,
  variantKey,
  waitUntil,
} from './cache.ts'
import { cacheIo } from './cache-io.ts'
import { platformOf } from './context-parts.ts'
import { typedHeaders, utf8Text } from './kept-body.ts'
import { endRequest } from './request-end.ts'
import { runInRequest } from './runtime.ts'
import { shelfOf } from './shelf.ts'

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
  /** What `fyrqo/i18n` reads while a copy renders. */
  localeOf: (ctx: RequestContext) => unknown
  /** How its languages spell a page's address (`i18n.translatePaths`). */
  spell?: Spell | undefined
  /** Copies the build rendered, by path (`prerender` with `revalidate`). */
  seed: Record<string, CacheEntry> | undefined
  /** Reports what failed behind an answer: a background render, the store. */
  report: (error: unknown, ctx: RequestContext, label: string) => void
  /** The answer with a copy's body, held whole, so it can be tagged for conditional requests. */
  again: (body: string, init: { status: number; headers: Headers }) => Response
  /** `app.cdn`: `revalidateTag()` purges the CDN's copies of a tag too. */
  purge?: ((tags: readonly string[]) => Promise<void>) | undefined
  /** The `revalidate.query` lists of the app's routes. */
  queries: AppCache['queries']
}

/** A route answered from the cache: its rule, its own `Cache-Control`, and how it renders. */
export interface CachedRoute {
  rule: RevalidateRule
  /** The address that names the copy: the request's, with the parameters of `rule.query` alone. */
  url: URL
  /** What the host's own cache is told beside the copy (`varyByQuery` of its platform). */
  told?: readonly (readonly [name: string, value: string])[] | undefined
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

/** A render on its way into the cache. */
interface Render {
  run: SharedRun<CacheEntry | null>
  /** Later renders have higher numbers. */
  id: number
  /**
   * The first render of this copy since it was last invalidated: this one, or one that took so long that another was
   * begun beside it. Each from here on may store what it gives.
   */
  since: number
  tags: readonly string[]
}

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

/** Drops the oldest entry of a map past `max`. */
function bound<K, V>(map: Map<K, V>, max: number, drop?: (value: V) => void): void {
  for (const [k, v] of map) {
    if (map.size <= max) return
    map.delete(k)
    drop?.(v)
  }
}

/** The headers of a copy: everything but its `Cache-Control`, which each answer gets from its route. */
const copyHeaders = (headers: [string, string][]): [string, string][] =>
  headers.filter(([k]) => k !== 'cache-control')

/** What a copy keeps of an answer, or `undefined` for one that is not shared or whose body is no text. */
async function kept(res: Response): Promise<Pick<CacheEntry, 'body' | 'headers'> | undefined> {
  if (!shareable(res)) return undefined
  const blob = await res.blob()
  const body = utf8Text(await blob.arrayBuffer())
  return body === undefined ? undefined : { body, headers: copyHeaders(typedHeaders(res, blob)) }
}

/** Only successful, non-personal answers are shared between visitors: no cookie, and no `private` or `no-store` from
 * the route or its loaders; and text, which is how a copy is kept. */
const shareable = (res: Response): boolean =>
  res.status === 200 &&
  !res.headers.has('set-cookie') &&
  !notShared(res.headers.get('cache-control')) &&
  textual(res.headers.get('content-type'))

/**
 * Whether a refresh found that the page is gone (404, 410) or has moved (a redirect): an answer, and no failure. Any
 * other error may be passed on from a service that is away for a moment.
 */
const ends = (found: unknown): boolean =>
  isAnswer(found) &&
  (found.status === 404 || found.status === 410 || (found.status >= 300 && found.status < 400))

/** What the server itself tells each visitor beside the copy: where they stand with the rate limits. */
const OWN_HEADERS = ['ratelimit-policy', 'ratelimit']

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
  const regenerating = new Map<string, Render>()
  let renders = 0
  const tagged = new Map<string, readonly string[]>()
  const uncacheable: AppCache['uncacheable'] = new Map()
  const changes = new Map<string, number>()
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
    changed(tag) {
      changes.delete(tag)
      changes.set(tag, Date.now())
      bound(changes, o.maxEntries)
    },
    uncacheable,
    seed,
    purge: o.purge,
    spell: o.spell,
    queries: o.queries,
  }
  registerCache(cache)
  /** The `every` timers, by cache key. */
  const timers = new Map<string, () => void>()
  /** The copies somebody asked for since their timer last ran. */
  const asked = new Map<string, true>()

  function rememberTags(key: string, route: CachedRoute) {
    if (!route.rule.tags.length) return
    tagged.delete(key)
    tagged.set(key, route.rule.tags)
    bound(tagged, o.maxEntries)
  }

  /** Whether `revalidateTag()` came for one of the route's tags since the copy was made, wherever it is kept. */
  const changedSince = (copy: CacheEntry, { tags }: RevalidateRule): boolean =>
    changes.size > 0 && tags.some((tag) => copy.time < (changes.get(tag) ?? 0))

  /** Renders a copy behind the answers. When that fails, the copy there is stays, and who began it reports it. */
  function refresh(key: string, route: CachedRoute, ctx: RequestContext): Promise<unknown> {
    let mine = false
    const begin = (): Render['run'] => {
      mine = true
      return regenerate(key, route, ctx, true)
    }
    return shared(() => regenerating.get(key)?.run, begin).catch((e) => {
      // Without the query: what a visitor sent there may be a secret, and this log is not redacted.
      const page = ctx.url.host + ctx.url.pathname
      if (mine && !ends(e)) o.report(e, ctx, `regenerating ${page} failed`)
    })
  }

  /**
   * Refreshes `key` on the host's timer, `every` seconds from now; nothing on a host without timers. A copy nobody
   * asked for meanwhile goes stale: the next request refreshes it, and has the timer run again.
   */
  function arm(key: string, route: CachedRoute, ctx: RequestContext): void {
    const every = route.rule.every
    const timer = timerOf(platformOf(ctx))
    if (every === undefined || !timer || timers.has(key)) return
    const cancel = timer(every * 1000, () => {
      timers.delete(key)
      if (asked.delete(key)) void refresh(key, route, ctx)
    })
    timers.set(key, cancel)
    bound(timers, o.maxEntries, (c) => c())
  }

  /** Whether render `id` may store its copy: no invalidation has come since it began. */
  const current = (key: string, id: number): boolean => {
    const render = regenerating.get(key)
    return render !== undefined && id >= render.since
  }

  /** Lets a program in front of this server give out a copy that is fresh. */
  function shelve(key: string, entry: CacheEntry, route: CachedRoute, ctx: RequestContext): void {
    const { fresh, tags } = route.rule
    // In a codec's type it is for some of the visitors only.
    const { type } = route
    if (type !== undefined) return
    shelfOf()?.put(key.slice(prefix.length), {
      route: ctx.route.id ?? '',
      status: entry.status,
      headers: [...entry.headers, ['cache-control', route.cacheControl]],
      body: entry.body,
      time: entry.time,
      until: Math.min(entry.time + fresh * 1000, Number.MAX_SAFE_INTEGER),
      tags,
      most: o.maxEntries,
    })
  }

  /** The page is gone: its copy goes too, and the next request gets what the route answers now. */
  function forget(key: string, route: CachedRoute, ctx: RequestContext): void {
    const built = builtPath(route, route.url)
    if (built) seed.delete(built)
    io.drop(key, ctx)
    shelfOf()?.take(key.slice(prefix.length))
  }

  /** Renders the copy for everybody, or `null` if it must not be stored. `behind`: an older copy is there. */
  async function render(
    id: number,
    key: string,
    route: CachedRoute,
    ctx: RequestContext,
    behind: boolean,
  ): Promise<CacheEntry | null> {
    // Both cold fills and background refreshes get independent request stores.
    const data = new Map<unknown, unknown>()
    data.set(URL_KEY, new URL(route.url))
    data.set(I18N_KEY, o.localeOf(ctx))
    data.set(STORES_KEY, new Map())
    data.set(WAIT_UNTIL_KEY, (task: Promise<unknown>) => waitUntil(platformOf(ctx), task))
    const gone = (found: unknown): void => {
      if (behind && ends(found) && current(key, id)) forget(key, route, ctx)
    }
    let res: Response | undefined
    let copy: Awaited<ReturnType<typeof kept>>
    try {
      res = await runInRequest({ data }, route.render)
    } catch (e) {
      gone(e)
      throw e
    } finally {
      endRequest(data, res)
    }
    if (res) copy = await kept(res)
    if (!res || !copy) {
      gone(res)
      if ((!res || res.status === 200) && current(key, id)) {
        const until = Date.now() + Math.min(route.rule.fresh * 1000, CACHE_UNSHARED_TIME)
        uncacheable.set(key, { until, tried: uncacheable.get(key)?.tried ?? false })
        bound(uncacheable, o.maxEntries)
      }
      void res?.body?.cancel().catch(() => {})
      return null
    }
    uncacheable.delete(key)
    const entry: CacheEntry = { ...copy, status: res.status, time: Date.now() }
    // Invalidated while it rendered: its visitors asked before the change and get this copy, the cache
    // does not. Checked in the same step as the write, so no invalidation fits between the two.
    if (o.dev || !current(key, id)) return entry
    const built = builtPath(route, route.url)
    if (built) seed.delete(built)
    // Kept while it can still be served: fresh, then stale while it regenerates.
    io.write(key, entry, route.rule.fresh + route.rule.stale, ctx)
    // The next request gets this one from here, which says that somebody asks for it (`every`).
    shelfOf()?.take(key.slice(prefix.length))
    arm(key, route, ctx)
    return entry
  }

  /** Begins a render into the cache. The caller has the host keep it alive for all who wait for it. */
  function regenerate(
    key: string,
    route: CachedRoute,
    ctx: RequestContext,
    behind = false,
  ): Render['run'] {
    rememberTags(key, route)
    const id = ++renders
    // Those lost when the host ended their requests, and asked for by nobody since.
    if (regenerating.size >= o.maxEntries)
      for (const [k, { run }] of regenerating) if (run.over) regenerating.delete(k)
    const run = new SharedRun(async () => {
      try {
        return await render(id, key, route, ctx, behind)
      } finally {
        // Not the render a later request started for the same copy.
        if (regenerating.get(key)?.id === id) regenerating.delete(key)
      }
    }, SHARED_RUN_TIMEOUT)
    const since = regenerating.get(key)?.since ?? id
    regenerating.set(key, { run, id, since, tags: route.rule.tags })
    return run
  }

  return {
    async serve(route, ctx, requestHeaders) {
      // The host is part of the key: a request with a forged `Host` header can't fill the cache with a page
      // whose links point elsewhere and have it served to everyone. Translated: one entry per locale (`query`
      // and `none` routing serve them at one URL).
      const url = cacheKey(route.url, o.translated ? ctx.locale : undefined, o.maxHosts)
      const key = prefix + (route.endpoint ? variantKey(`GET ${url}`, route.type) : url)
      const { rule } = route
      const send = (entry: CacheEntry, state?: State): Response => {
        const headers = new Headers(entry.headers)
        if (state) {
          headers.set(CACHE_STATE_HEADER, state)
          headers.set('age', String(Math.max(0, Math.floor((Date.now() - entry.time) / 1000))))
        }
        headers.set('cache-control', route.cacheControl)
        for (const [name, value] of route.told ?? []) headers.set(name, value)
        // What the hooks set for this visitor stays off: caches in front of the app give the copy to others.
        for (const name of OWN_HEADERS) {
          const value = requestHeaders.get(name)
          if (value !== null && !headers.has(name)) headers.set(name, value)
        }
        return o.again(entry.body, { status: entry.status, headers })
      }
      /**
       * For this visitor alone. The first such answer that could be shared ends the wait for the next try, once: where
       * only the answer for nobody can't be shared (it sets a new visitor's cookie), each visitor would cost two renders.
       */
      const alone = async (): Promise<Response> => {
        const res = await route.alone()
        const wait = uncacheable.get(key)
        if (wait && !wait.tried && shareable(res)) uncacheable.set(key, { until: 0, tried: true })
        return res
      }
      const running = (): Render['run'] | undefined => regenerating.get(key)?.run
      // A render goes on for the others and the cache when the route's `timeout` answers the request that began it.
      const begin = (): Render['run'] => {
        const run = regenerate(key, route, ctx)
        waitUntil(platformOf(ctx), run.done)
        return run
      }
      if (o.dev) {
        const made = await shared(running, begin)
        return made ? send(made) : route.alone()
      }
      if (rule.every !== undefined) {
        asked.set(key, true)
        bound(asked, o.maxEntries)
      }
      for (;;) {
        const read = io.read(key, ctx)
        const stored = isThenable(read) ? await read : read
        const built = seed.size > 0 ? builtPath(route, route.url) : undefined
        if (stored && built) seed.delete(built)
        const found = stored ?? (built ? seed.get(built) : undefined)
        const entry = found && !changedSince(found, rule) ? found : undefined
        const age = entry ? Date.now() - entry.time : Number.POSITIVE_INFINITY
        if (entry && age < (rule.fresh + rule.stale) * 1000) {
          rememberTags(key, route)
          if (age < rule.fresh * 1000) {
            // A copy the build made, or another instance stored: this instance's timer takes it over.
            arm(key, route, ctx)
            shelve(key, entry, route, ctx)
            return send(entry, 'HIT')
          }
          waitUntil(platformOf(ctx), refresh(key, route, ctx))
          return send(entry, 'STALE')
        }
        if ((uncacheable.get(key)?.until ?? 0) > Date.now()) return alone()
        const other = running()
        const fresh = await (other && !other.over ? other.joined() : begin().result())
        // Another request's render is lost, or takes too long: there may be a copy by now, else this request renders.
        if (fresh === LOST) continue
        // Not cacheable (an error, a cookie was set, a binary body): answered for this visitor alone.
        return fresh ? send(fresh, 'MISS') : alone()
      }
    },
  }
}
