/** Shared rendering of cacheable pages and endpoints, including CDN invalidation. */

import { readEnv } from '#config'
import { CACHE_GUARDED, CACHE_MAX_ENTRIES, CACHE_PAGE, REVALIDATE_STALE } from '#config/defaults'
import { notShared } from '#config/http'
import { readLate } from '#config/read-late'
import {
  derivedCacheControl,
  type EndpointModule,
  hostPlatform,
  type RequestContext,
  type RevalidateRule,
  type RouteDef,
  requestLocals,
  revalidateRule,
  routed,
  withPluginValues,
} from '#router'
import { queryLists } from '#router/rules'
import type * as Spec from '#spec'
import type { AppOptions } from './app-types.ts'
import type { BuiltinCode } from './builtins.ts'
import { cacheStore, isCacheStore, namedQuery } from './cache.ts'
import { purgeOwn } from './cdn.ts'
import { type checkCodecs, responseType } from './codecs.ts'
import { platformOf } from './context-parts.ts'
import { needsCredential, operationOf } from './contract.ts'
import { createCookies, headerSetter } from './cookies.ts'
import { localeState } from './i18n.ts'
import { again } from './kept-body.ts'
import { observeAs } from './observe.ts'
import { type PageContext, renderPage } from './pages.ts'
import { field, forCopy, platformTls, prerenders, sharedPlatform } from './platform.ts'
import { requestIdOf, requestObservers } from './request-context.ts'
import { type CachedRoute, responseCache } from './response-cache.ts'
import { withHeaders } from './responses.ts'
import { checkedAnswer, typedSearch } from './route-handler.ts'
import { keepInner } from './rust-request.ts'
import { nobodysSession } from './session.ts'

/** The response cache's store from `app.cache`; a `CacheStore` given as `app.cache` itself is refused. */
function storeOf(cache: AppOptions['cache'], bindings: () => Record<string, unknown> | undefined) {
  if (isCacheStore(cache))
    throw new Error(
      '`app.cache` is `{ store, maxEntries, maxHosts }` now: pass your CacheStore as `cache.store`.',
    )
  return cacheStore(cache?.store, bindings, cache?.maxEntries ?? CACHE_MAX_ENTRIES)
}

/** What few renders read, and what is the app's or the host's own. */
const withShared = readLate<
  { ctx: RequestContext; id: () => string },
  Pick<RequestContext, 'requestId' | 'jobs' | 'channels'>
>({
  requestId: ({ id }) => id(),
  jobs: ({ ctx }) => ctx.jobs,
  channels: ({ ctx }) => ctx.channels,
})

/**
 * `ctx` for a shared copy: the copy is for everyone, so nothing of the visitor who caused it gets in. The request
 * has no cookie or other header of theirs, and `locals` is empty (the hooks filled it for that visitor). What
 * remains is what the cache key names (the URL, its params and typed query, and the locale) and what is the
 * host's or the app's.
 */
function shared(
  ctx: RequestContext,
  url: URL,
  search: Record<string, unknown>,
  request: Request,
  headers: Headers,
  writeAudit: ReturnType<typeof requestObservers>['writeAudit'],
): RequestContext {
  // Never spread a visitor's context: what plugins derived, TLS peers and host metadata belong to one request.
  let id: string | undefined
  const idOf = (): string => {
    id ??= requestIdOf(request, undefined)
    return id
  }
  const locals = requestLocals()
  const own = {
    request,
    url: new URL(url),
    path: ctx.path,
    params: ctx.params,
    search,
    route: ctx.route,
    locale: ctx.locale,
    platform: hostPlatform(sharedPlatform(platformOf(ctx))),
    tls: platformTls(undefined),
    audit: (event: string, details: Record<string, unknown> = {}) =>
      writeAudit(event, details, idOf(), null, locals, undefined),
    defer: ctx.defer,
    kv: ctx.kv,
    db: ctx.db,
    files: ctx.files,
    kvs: ctx.kvs,
    dbs: ctx.dbs,
    locals,
    setHeader: headerSetter(headers),
    cookies: createCookies(request, headers),
    session: nobodysSession,
  }
  const copy: RequestContext = withPluginValues(withShared(own, { ctx, id: idOf }))
  keepInner(copy, { headers: { all: headers }, loaded: undefined })
  return copy
}

/**
 * Makes the context of the render everybody gets, with what the plugins derive in it, as loaders and handlers expect.
 * None when a plugin can't do that without a visitor: each visitor then gets a render of their own.
 */
function sharedContext({ app, dev, report }: PageContext) {
  const { writeAudit } = requestObservers(app)
  /** The routes for which a plugin failed, by id: each is reported once, until it works again. */
  const failing = new Set<string | null>()
  return async (
    ctx: RequestContext,
    { url, search }: ReturnType<typeof namedBy>,
    request: Request,
    headers: Headers,
  ): Promise<RequestContext | Response | undefined> => {
    const parsed = await search()
    if ('response' in parsed) return parsed.response
    const copy = shared(ctx, url, parsed.value, request, headers, writeAudit)
    if (dev) observeAs(request, ctx.request)
    try {
      await app.plugins?.derive(routed(copy))
      failing.delete(ctx.route.id)
      return copy
    } catch (e) {
      const why = `a plugin's \`derive\` failed without a visitor, so ${ctx.url.pathname} is not cached`
      if (!failing.has(ctx.route.id)) report(e, ctx, 'regenerate', 200, why)
      failing.add(ctx.route.id)
      return undefined
    }
  }
}

/**
 * What a cached answer says to the caches in front of the app. A route some requests are refused at (`gated`: it
 * has a guard, a `before` hook, a credential to show) is for the server's own cache only: another cache would give
 * the copy to everybody without asking. Only the route's own `cache` says otherwise.
 */
function outside(
  { app, dev }: PageContext,
  rule: RevalidateRule,
  own: Spec.RouteRules,
  endpoint: EndpointModule | undefined,
  gated: boolean,
): string {
  if (own.cache !== undefined) return own.cache
  if (dev) return CACHE_PAGE
  return gated ||
    app.plugins?.guards(own) ||
    (endpoint && needsCredential(app.options?.api, operationOf(endpoint, 'GET')))
    ? CACHE_GUARDED
    : derivedCacheControl(rule)
}

/** `platform.varyByQuery(names, search)` of a host with a cache of its own: the headers that tell it what a copy is for. */
type VaryByQuery = (names: readonly string[], search: string) => CachedRoute['told']
const isVaryByQuery = (value: unknown): value is VaryByQuery => typeof value === 'function'

/** What names the copy a request gets: its address, with the parameters of `rule.query` alone, and `ctx.search` of it. */
function namedBy(
  { app, i18n }: PageContext,
  route: RouteDef,
  ctx: RequestContext,
  { query }: RevalidateRule,
  schema: unknown,
) {
  if (!query) return { url: ctx.url, told: undefined, search: () => ({ value: ctx.search }) }
  const url = new URL(ctx.url)
  url.search = namedQuery(ctx.url.search, query)
  const vary = field(platformOf(ctx), 'varyByQuery')
  // With `query` routing the language is in the query, and a copy has one language.
  const own = i18n?.o.routing === 'query' ? [...query, i18n.o.queryParam] : query
  return {
    url,
    told: isVaryByQuery(vary) ? vary(own, ctx.url.search) : undefined,
    search: () => typedSearch(app, route, schema, url.searchParams),
  }
}

/** A key of the app's CDN: a binding of the host, or the environment. */
const secretOf =
  (bindings: () => Record<string, unknown> | undefined) =>
  (name: string): string | undefined => {
    const v = bindings()?.[name] ?? readEnv(name)
    return typeof v === 'string' ? v : undefined
  }

/** Resolve cache policy once for this app and build per-request entries only when eligible. */
export function routeCache(
  pages: PageContext,
  code: BuiltinCode,
  codecs: ReturnType<typeof checkCodecs> | undefined,
  withCodecs: <C extends RequestContext>(ctx: C) => C,
  bindings: () => Record<string, unknown> | undefined,
) {
  const { app, dev, report, i18n } = pages
  // Off unless the app asks (`app.cdn`, or `cdn` in src/hooks.ts, which wins), and never in dev.
  const cdn = app.options?.dev ? undefined : app.options?.cdn
  const ownCdn = app.options?.dev ? undefined : app.hooks?.cdn
  const cdnTag = ownCdn ? ownCdn.tagHeader : cdn ? code.cache?.tagHeader(cdn) : undefined
  const cdnPurge = cdn ? code.cache?.purge : undefined
  const cached = responseCache({
    store: storeOf(app.options?.cache, bindings),
    build: app.manifest.cacheId,
    dev,
    maxEntries: app.options?.cache?.maxEntries ?? CACHE_MAX_ENTRIES,
    maxHosts: app.options?.cache?.maxHosts,
    translated: i18n !== null,
    localeOf: (ctx) => localeState(app, ctx),
    spell:
      i18n?.o.pathTranslations &&
      ((path, locale, back) => i18n.rt.routeSpelling(i18n.o, path, locale, back)),
    seed: app.seed,
    queries: () => queryLists(app.routes, app.options?.rules),
    report: (e, ctx, label) => report(e, ctx, 'regenerate', 200, label),
    again,
    ...(ownCdn
      ? { purge: (tags: readonly string[]) => purgeOwn(ownCdn, tags) }
      : cdn && cdnPurge
        ? { purge: (tags: readonly string[]) => cdnPurge(cdn, tags, secretOf(bindings)) }
        : {}),
  })
  const defaultStale = app.options?.revalidate?.stale ?? REVALIDATE_STALE
  const everybody = sharedContext(pages)
  /**
   * The cache entry of a page or GET endpoint with `revalidate`, when this request may be answered from it: not a
   * build render, not marked personal by the route's `cache` or by what the hooks set (a cookie, `private`,
   * `no-store`; decided before the lookup). `gated`: a guard or a `before` hook let the request in.
   */
  function cachedRoute(
    route: RouteDef,
    ctx: RequestContext,
    requestHeaders: Headers,
    endpoint: EndpointModule | undefined,
    own: Spec.RouteRules,
    gated: boolean,
  ): CachedRoute | undefined {
    const leaf = endpoint ?? route.page
    const rule = revalidateRule(own.revalidate, defaultStale)
    const method = ctx.request.method
    if (
      !rule ||
      !leaf ||
      (method !== 'GET' && method !== 'HEAD') ||
      prerenders(ctx) ||
      notShared(own.cache) ||
      requestHeaders.has('set-cookie') ||
      notShared(requestHeaders.get('cache-control'))
    )
      return undefined
    // As it names the copy, not as the first visitor wrote it: without the slash, `k` for `%6b`.
    const named = namedBy(pages, route, ctx, rule, leaf.search)
    const cacheControl = outside(pages, rule, own, endpoint, gated)
    if (endpoint) {
      // With codecs, data is written by `Accept`: one copy per type, rendered in that type; none when Accept names
      // no type the app writes (the 406 is the request's own).
      const type = codecs && responseType(codecs, ctx.request.headers.get('accept'))
      if (type === undefined && codecs) return undefined
      const answered = async (by: RequestContext, set: Headers, cache: string | undefined) =>
        withHeaders(await checkedAnswer(app, route, endpoint, by, set, cache), set)
      return {
        rule,
        url: named.url,
        told: named.told,
        cacheControl,
        endpoint: true,
        ...(type ? { type } : {}),
        render: async () => {
          const headers = new Headers()
          const request = new Request(named.url, type ? { headers: { accept: type } } : {})
          const copy = await everybody(ctx, named, request, headers)
          if (!copy || copy instanceof Response) return copy
          // With what the handler set through `ctx`: a cookie or `private` there makes the answer personal too.
          return answered(withCodecs(copy), headers, undefined)
        },
        alone: () => answered(ctx, requestHeaders, own.cache),
      }
    }
    const page = route.page
    if (!page) return undefined
    return {
      rule,
      url: named.url,
      told: named.told,
      cacheControl,
      endpoint: false,
      render: async () => {
        const headers = new Headers()
        // Complete HTML (no streaming): it's stored and replayed.
        const request = forCopy(new Request(named.url, { headers: { accept: 'text/html' } }))
        const copy = await everybody(ctx, named, request, headers)
        if (!copy || copy instanceof Response) return copy
        return renderPage(pages, page, route.layouts, copy, headers, route.loading, own.cache)
      },
      alone: async () =>
        renderPage(pages, page, route.layouts, ctx, requestHeaders, route.loading, own.cache),
    }
  }

  return { cached, cachedRoute, cdnTag }
}
