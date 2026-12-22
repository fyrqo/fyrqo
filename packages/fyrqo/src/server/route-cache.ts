/** Shared rendering of cacheable pages and endpoints, including CDN invalidation. */
import { readEnv } from '#config'
import { CACHE_MAX_ENTRIES, PRERENDER_HEADER, REVALIDATE_STALE } from '#config/defaults'
import {
  type EndpointModule,
  hostPlatform,
  type RequestContext,
  type RouteDef,
  requestLocals,
  revalidateRule,
  withPluginValues,
} from '#router'
import { buffered } from '#router/codecs'
import type * as Spec from '#spec'
import type { AppOptions } from './app-types.ts'
import type { BuiltinCode } from './builtins.ts'
import { cacheStore, isCacheStore, notShared } from './cache.ts'
import { purgeOwn } from './cdn.ts'
import { type checkCodecs, responseType } from './codecs.ts'
import { createCookies } from './cookies.ts'
import { type PageContext, renderPage } from './pages.ts'
import { platformEnv, platformTls } from './platform.ts'
import { requestIdOf } from './request-context.ts'
import { type CachedRoute, responseCache } from './response-cache.ts'
import { withHeaders } from './responses.ts'
import { callEndpoint, checkedAnswer } from './route-handler.ts'
import { noSession } from './session.ts'

/** The response cache's store from `app.cache`; a `CacheStore` given as `app.cache` itself is refused. */
function storeOf(cache: AppOptions['cache'], bindings: () => Record<string, unknown> | undefined) {
  if (isCacheStore(cache))
    throw new Error(
      '`app.cache` is `{ store, maxEntries, maxHosts }` now: pass your CacheStore as `cache.store`.',
    )
  return cacheStore(cache?.store, bindings, cache?.maxEntries ?? CACHE_MAX_ENTRIES)
}

/**
 * `ctx` for a shared copy: the copy is for everyone, so nothing of the visitor who caused it gets in. The request
 * has no cookie or other header of theirs, and `locals` is empty (the hooks filled it for that visitor). What
 * remains is what the cache key names: the URL, its params and typed query, and the locale.
 */
function shared(ctx: RequestContext, request: Request, headers: Headers): RequestContext {
  // Never spread a visitor's context. Plugin-derived values, TLS peers and host metadata
  // belong to a single request. Only the application's bindings can cross this boundary.
  let id: string | undefined
  return withPluginValues({
    request,
    url: new URL(request.url),
    params: ctx.params,
    search: ctx.search,
    route: ctx.route,
    locale: ctx.locale,
    platform: hostPlatform({ env: platformEnv(ctx.platform) }),
    tls: platformTls(undefined),
    get requestId() {
      id ??= requestIdOf(request, undefined)
      return id
    },
    audit: ctx.audit,
    defer: ctx.defer,
    kv: ctx.kv,
    db: ctx.db,
    files: ctx.files,
    kvs: ctx.kvs,
    dbs: ctx.dbs,
    get jobs() {
      return ctx.jobs
    },
    locals: requestLocals(),
    setHeader: (k, v) => headers.set(k, v),
    cookies: createCookies(request, headers),
    session: noSession,
  })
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
    maxEntries: app.options?.cache?.maxEntries ?? CACHE_MAX_ENTRIES,
    maxHosts: app.options?.cache?.maxHosts,
    translated: i18n !== null,
    seed: app.seed,
    report: (e, ctx, key) => report(e, ctx, 'regenerate', 200, `regenerating ${key} failed`),
    buffered,
    ...(ownCdn
      ? { purge: (tags: readonly string[]) => purgeOwn(ownCdn, tags) }
      : cdn && cdnPurge
        ? {
            purge: (tags: readonly string[]) =>
              cdnPurge(cdn, tags, (name) => {
                const v = bindings()?.[name] ?? readEnv(name)
                return typeof v === 'string' ? v : undefined
              }),
          }
        : {}),
  })
  const defaultStale = app.options?.revalidate?.stale ?? REVALIDATE_STALE
  /**
   * The cache entry of a page or GET endpoint with `revalidate`, when this request may be answered from it: not in
   * dev, not a build render, not marked personal by the route's `cache` or by what the hooks set (a cookie,
   * `private`, `no-store`; decided before the lookup).
   */
  function cachedRoute(
    route: RouteDef,
    ctx: RequestContext,
    requestHeaders: Headers,
    endpoint: EndpointModule | undefined,
    own: Spec.RouteRules,
  ): CachedRoute | undefined {
    const leaf = endpoint ?? route.page
    const rule = revalidateRule(own.revalidate, defaultStale)
    const cacheControl = own.cache
    const method = ctx.request.method
    if (
      !rule ||
      !leaf ||
      dev ||
      (method !== 'GET' && method !== 'HEAD') ||
      ctx.request.headers.get(PRERENDER_HEADER) === '1' ||
      notShared(cacheControl) ||
      requestHeaders.has('set-cookie') ||
      notShared(requestHeaders.get('cache-control'))
    )
      return undefined
    const url = ctx.request.url
    if (endpoint) {
      // With codecs, data is written by `Accept`: one copy per type, rendered in that type; none when Accept names
      // no type the app writes (the 406 is the request's own).
      const type = codecs && responseType(codecs, ctx.request.headers.get('accept'))
      if (type === undefined && codecs) return undefined
      return {
        rule,
        cacheControl,
        endpoint: true,
        ...(type ? { type } : {}),
        render: () => {
          const request = new Request(url, type ? { headers: { accept: type } } : {})
          return checkedAnswer(
            app,
            route,
            endpoint,
            withCodecs(shared(ctx, request, new Headers())),
            undefined,
            callEndpoint,
          )
        },
        alone: async () =>
          withHeaders(await checkedAnswer(app, route, endpoint, ctx, cacheControl), requestHeaders),
      }
    }
    const page = route.page
    if (!page) return undefined
    return {
      rule,
      cacheControl,
      endpoint: false,
      render: () => {
        const headers = new Headers()
        // Complete HTML (no streaming): it's stored and replayed.
        const request = new Request(url, {
          headers: { accept: 'text/html', [PRERENDER_HEADER]: '1' },
        })
        return renderPage(
          pages,
          page,
          route.layouts,
          shared(ctx, request, headers),
          headers,
          route.loading,
          cacheControl,
        )
      },
      alone: () =>
        renderPage(pages, page, route.layouts, ctx, requestHeaders, route.loading, cacheControl),
    }
  }

  return { cached, cachedRoute, cdnTag }
}
