import {
  BACKGROUND_MAX_TASKS,
  CACHE_BUILTIN,
  CSRF,
  ETAG,
  LANG,
  TRAILING_SLASH,
} from '#config/defaults'
import { wantsNonce } from '#config/headers'
import { BROKEN_ANSWER, logError } from '#config/log'
import { canonicalPath, normalizedPath, trailingSlash } from '#config/paths'
import { observeOf } from '#config/timing'
import { createData, createPubSub, createQueue, deferredKv } from '#data'
import { channelSenders } from '#realtime/senders'
import { closeChannels } from '#realtime/server'
import {
  type Cookies,
  contextStores,
  type HookRequestContext,
  type RequestContext,
  requestLocals,
  runAfter,
  withPluginValues,
} from '#router'
import { unlessError } from '#router/answers'
import { bindCodecs, bindErrors, bodies, buffered } from '#router/codecs'
import { folderParams } from '#router/match'
import { verifyModules } from '#router/rules'
import type * as Spec from '#spec'
import { installStoreSync } from '#store/sync'
import { type Access, admitted, ask, checksOf } from './access.ts'
import { builtinCode } from './app-options.ts'
import type { App, Handler, HookContext } from './app-types.ts'
import { waitUntil } from './cache.ts'
import { cdnCode, withCdnTags } from './cdn.ts'
import { checkCodecs, requestCodecs } from './codecs.ts'
import { requestContext } from './context.ts'
import { type Operation, operationOf, unauthorized } from './contract.ts'
import { cookieNamed, createCookies } from './cookies.ts'
import { corsCode } from './cors.ts'
import { clientGone, goneResponse } from './disconnect.ts'
import { pagesAhead } from './document.ts'
import { answerElsewhere } from './elsewhere.ts'
import { etagCode } from './etag.ts'
import { type I18nRuntime, pageFile, redirectTo, requestLocale } from './i18n.ts'
import { idempotencyCode } from './idempotency.ts'
import { askedOf, inRequest } from './in-request.ts'
import { appChannels, appJobs, envReader, noJobs } from './jobs.ts'
import { observe, observed, timed, withObserved } from './observe.ts'
import { configureFetch } from './outbound.ts'
import { fromThrown, renderPage } from './pages.ts'
import { field, platformEnv, prerenders, watchBody } from './platform.ts'
import { rateLimitCode } from './rate-limit.ts'
import {
  clientAddress,
  crossSite,
  envOf,
  isForm,
  requestIdOf,
  requestObservers,
  routeAvailability,
  runOnce,
  wantsHtml,
} from './request-context.ts'
import {
  asciiAddress,
  clearPagesAhead,
  endpointAnswer,
  error,
  finish,
  inPlaceOf,
  json,
  navigationRedirect,
  notFound,
  plainError,
  redirect,
  refusal,
  varyOn,
  withAddress,
  withHeaderRules,
  withHeaders,
} from './responses.ts'
import { routeCache } from './route-cache.ts'
import {
  applyLimits,
  channelResponse,
  checkedAnswer,
  hooksOf,
  layoutAfter,
  limitsOf,
  reportChanges,
  routeInfo,
  routeOfRequest,
  typedSearch,
  unrouted,
} from './route-handler.ts'
import { type Found, routeFinder } from './routing.ts'
import { bodyInput, limitBody, routeHeaderRules, rulesOf, targetOf, within } from './rules.ts'
import { keepInner } from './rust-request.ts'
import { securityCode } from './security.ts'
import { noSession, sessionsCode } from './session.ts'
import { Starting } from './starting.ts'
import { isUpgrade } from './upgrade.ts'
import { guarded, ownAnswer } from './visitor.ts'
import { joinWorkers } from './workers.ts'

// The shapes the build writes and both runtimes read come from `@fyrqo/spec` (generated with
// the Rust types). Only what can't be JSON (an app's own cache store) is added here.
export type { Builtin, ClientManifest, ClientNavigation } from '#spec'

export { etag } from './etag.ts'

type Resolution = ReturnType<I18nRuntime['resolveLocale']>

/**
 * Creates the request handler for an app: a plain `(Request) => Response`, runnable anywhere. Every built-in
 * plugin's code is there, used as the options ask (`cors`, `rateLimit`, `cdn`, `etag`, `security`).
 */
export function createHandler(app: App): Handler {
  return createAppHandler({
    workers: joinWorkers,
    senders: channelSenders,
    ...app,
    builtins: {
      cors: corsCode,
      rateLimit: rateLimitCode,
      cache: cdnCode,
      etag: etagCode,
      securityHeaders: securityCode,
      sessions: sessionsCode,
      idempotency: idempotencyCode,
      ...app.builtins,
    },
  })
}

/**
 * `createHandler` with only the built-in plugins' code `app.builtins` brings (RFC 0031 §1): the server entry the build
 * writes passes the parts the app uses, so an app without them bundles none of their code.
 */
export function createAppHandler(app: App): Handler {
  verifyModules(app.routes, app.hooks, app.channels)
  // `server.fetch`: the limits of the app's own `fetch` calls (`./outbound.ts`).
  configureFetch(app.options?.fetch)
  const dev = app.options?.dev ?? false
  const cors = app.options?.cors || null
  // Without rules from the build (an app made by hand), no headers: security headers are sent only when asked for.
  const headerRules = (app.options?.headers ?? []).filter(
    (rule) => Object.keys(rule.set ?? {}).length > 0 || (rule.remove ?? []).length > 0,
  )
  /** Whether browsers make pages of this app ahead: the answer to a change lets those go. */
  const ahead = pagesAhead(app.options ?? {}) && app.routes.some((r) => r.page)
  const code = builtinCode(app)
  if (cors) code.cors?.check(cors)
  /** Route rules (RFC 0019 §7): `backend.cors`, the config's path rules, then each route's own. */
  const rulesFor = rulesOf({
    rules: app.options?.rules,
    cors: cors ?? undefined,
    checkCors: code.cors?.check,
  })
  /** The rules a routed request was answered by: its headers and CORS go on the answer, last. */
  const answeredBy = new WeakMap<Request, Spec.RouteRules>()
  /** `security.cspNonce`: a nonce per request, in the policy and on Fyrqo's scripts. */
  const nonces = wantsNonce(headerRules) ? code.securityHeaders : undefined
  /** `security.report`: pages compared with the build's inventory, after the response. */
  const reports = app.options?.securityReport
  const checkPage = reports ? code.securityHeaders?.checkPage : undefined
  /** `app.etag`: a tag on buffered answers, and 304s. */
  const tag = (app.options?.etag ?? ETAG) ? code.etag : undefined
  const { writeAudit, report } = requestObservers(app)
  /** Deferred work (`ctx.defer`, `background()`) still running, across requests; past `app.deferMaxTasks`, it waits. */
  let pending = 0
  const deferMax = app.options?.deferMaxTasks ?? BACKGROUND_MAX_TASKS
  /** The latest platform `env` (Workers bindings are the same object for every request). */
  let bindings: Record<string, unknown> | undefined
  // The app's own drivers (`drivers` in src/hooks.ts) are made on first use, once the host's bindings are known.
  const data = createData(
    app.options?.data,
    () => bindings,
    app.hooks?.drivers,
    undefined,
    code.idempotency?.keys,
  )
  // The broker between instances (`drivers.pubsub`), if the app has one: `sync` stores and channel rooms use it.
  const pubsub = createPubSub(app.hooks?.drivers, () => bindings)
  installStoreSync(pubsub)
  const channelsFor = appChannels(app, pubsub)
  // `codecs` in src/hooks.ts: checked now, bound to each endpoint's context (`route()` reads bodies with them).
  const codecs = app.hooks?.codecs === undefined ? undefined : checkCodecs(app.hooks.codecs)
  const withCodecs = <C extends RequestContext>(ctx: C): C => {
    bindErrors(ctx.request, (error, where) =>
      report(
        error,
        ctx,
        where,
        500,
        where === 'stream' ? 'Event stream failed' : 'RPC handler failed',
      ),
    )
    if (codecs) bindCodecs(ctx, requestCodecs(codecs, ctx.request, { json, buffered }))
    return ctx
  }
  const jobs = appJobs({
    app,
    data,
    hasDb: app.options?.data?.db !== undefined || app.hooks?.drivers?.db !== undefined,
    queue: createQueue(app.hooks?.drivers, () => bindings),
    bindings: () => bindings,
    bind: (platform) => {
      bindings = platformEnv(platform) ?? bindings
    },
    channels: channelsFor,
    dev,
  })
  const sessions = app.options?.session
    ? code.sessions?.config(app.options.session, dev)
    : undefined
  // `ctx.kv` is made on first use (a driver of the app's may need the host's bindings), so sessions reach it lazily.
  const sessionStore = sessions
    ? code.sessions?.store(
        sessions,
        deferredKv(() => data.kv),
      )
    : undefined
  const owners = sessions && code.sessions?.owners(sessions, () => data.kv)
  /** `api`: the security schemes and versions requests are checked and routed by (RFC 0019). */
  const apiOptions = app.options?.api
  const retry = code.idempotency?.replays(apiOptions, code.idempotencyTtl)
  /** `app.trailingSlash`: where `/about/` and `/about` lead. */
  const slashes = app.options?.trailingSlash ?? TRAILING_SLASH
  /** `app.csrf`: refuse form posts from other sites (on unless `false`). */
  const csrf = app.options?.csrf ?? CSRF
  /** Origins allowed to post forms here: `trustedOrigins`, plus the CORS origins. */
  const trusted = [
    ...(app.options?.trustedOrigins ?? []),
    ...(cors?.origins.filter((o) => o !== '*') ?? []),
  ]
  /** A channel's address answers the pages of every origin whose connections it takes, whatever its path's CORS says. */
  const channelRules: Spec.RouteRules = {
    cors: trusted.length > 0 && { origins: trusted, credentials: true },
  }
  const i18n = app.options?.i18n && app.i18n ? { o: app.options.i18n, rt: app.i18n } : null
  // Only page responses participate. Apply preferences after hooks, the cache, conditional requests and header rules.
  const localePages =
    i18n && (i18n.o.neutralPaths || i18n.o.persistCountry)
      ? new WeakMap<Request, Resolution>()
      : undefined
  const prefs = app.options?.preferences?.declared?.length ? app.options.preferences : null
  const { isServed, pagesServed } = routeAvailability(app)
  const routes = routeFinder(app, isServed)

  const fallbacks = (app.fallbacks ?? []).map((f) => ({
    ...f,
    id: (f.id ?? f.pattern).replace(/^\/(?=.)/, ''),
    params: folderParams(f.pattern),
  }))
  const resolvedPaths = new WeakMap<Request, string>()
  /** The path of the version that answers a request, when `api.version` picked it: header rules match it too. */
  const versionedPaths = apiOptions?.version ? new WeakMap<Request, string>() : undefined
  const pages = {
    resolvedPaths,
    app,
    dev,
    report,
    pagesServed,
    slashes,
    csrf,
    trusted,
    i18n,
    prefs,
    fallbacks,
  }
  const elsewhere = answerElsewhere(pages, code, rulesFor)
  const { cached, cachedRoute, cdnTag } = routeCache(
    pages,
    code,
    codecs,
    withCodecs,
    () => bindings,
  )
  const hook = app.hooks?.handle
  /** The requests that ended the visitor's session or gave it a new id. */
  const otherSession = new WeakSet<Request>()
  async function handle(
    request: Request,
    platform: unknown,
    nonce: string | undefined,
  ): Promise<Response> {
    bindings = platformEnv(platform) ?? bindings
    const url = new URL(request.url)
    // A host's (or an outside scheduler's) cron tick, when the app has jobs and the secret is set.
    const cron = jobs?.cron(request, platform, envReader(platform))
    if (cron) return cron
    // `app.trailingSlash`: a 308 to the other form, or (`always`, `ignore`) routes see the path without its slash.
    if (url.pathname.includes('%')) url.pathname = normalizedPath(url.pathname)
    const slash = trailingSlash(url.pathname, slashes)
    if (slash && 'redirect' in slash) return redirect(slash.redirect + url.search, 308)
    if (slash) url.pathname = slash.path
    const headers = new Headers()
    // The locale, before hooks (they see `ctx.locale`); routes match the path without its prefix.
    const loc = i18n ? requestLocale(i18n, request, url, platform) : undefined
    if (loc || slash || headerRules.length) resolvedPaths.set(request, loc?.path ?? url.pathname)
    // The jar is made when `ctx.cookies` is read; the session needs only its own cookie, found without it.
    let jar: Cookies | undefined
    /** The answer is made from a cookie that the visitor sent. */
    let fromCookie = false
    const cookieHeader = sessions ? request.headers.get('cookie') : null
    // Drawn when read (a log, an audit event, an error page): most requests are none of those.
    let requestId: string | undefined
    const idOf = (): string => {
      requestId ??= requestIdOf(request, platform)
      return requestId
    }
    const locals = requestLocals()
    const audit = (event: string, details: Record<string, unknown> = {}): void =>
      writeAudit(event, details, idOf(), clientAddress(request, platform) ?? null, locals, platform)
    // Read before hooks, so they and every loader see it; written to the response once it is ready.
    const waitFor: Promise<unknown>[] = []
    const deferred: Promise<unknown>[] = []
    const defer = (task: PromiseLike<unknown> | (() => unknown)): void => {
      const run = Promise.resolve()
        .then(async () => unlessError(await (typeof task === 'function' ? task() : task)))
        .catch((e) => report(e, base, 'background', 200, 'deferred work failed'))
        .finally(() => {
          pending--
        })
      deferred.push(run)
      if (++pending > deferMax) waitFor.push(run)
      waitUntil(platform, run)
    }
    const reading = sessions
      ? code.sessions?.read(
          (name) => cookieNamed(cookieHeader, name),
          sessions,
          platform,
          dev,
          (event) => {
            otherSession.add(request)
            audit(event)
          },
          sessionStore,
          owners,
        )
      : undefined
    const loaded = reading instanceof Promise ? await reading : reading
    const base: HookContext = requestContext({
      request,
      url,
      path: () => loc?.path ?? base.url.pathname,
      platform,
      locals,
      audit,
      defer,
      headers,
      stores: contextStores(data),
      channels: channelsFor(platform),
      // A configured locale (resolution only returns those), or the app's `lang`.
      locale: loc?.locale ?? app.options?.lang ?? LANG,
      cookies: () => {
        jar ??= createCookies(request, headers, () => {
          fromCookie = true
        })
        return jar
      },
      session: () => (loaded ? loaded.session : noSession),
      requestId: idOf,
      jobs: () => (jobs ? jobs.client(platform, idOf()) : noJobs),
    })
    // Set, not spread in: no object made per request for a CSP that is off.
    if (nonce) base.nonce = nonce
    keepInner(base, headers, loaded)
    if (hook) routes.ahead(base, loc)
    /** Where the route's answer leads: that is in the request's locale already. */
    let sent: string | null = null
    // Not async where they only hand a promise on: each async layer costs every request more microtasks.
    const run = loc
      ? async (ctx: HookContext): Promise<Response> => {
          const routed = localized(await dispatch(ctx, headers, loc), ctx, loc)
          sent = routed.headers.get('location')
          return routed
        }
      : (ctx: HookContext): Promise<Response> => dispatch(ctx, headers, loc)
    const failed = (e: unknown, sent = headers): Promise<Response> =>
      fromThrown(pages, e, unrouted(base), sent, null)
    const answer =
      loaded && 'failure' in loaded
        ? (): Promise<Response> => failed(loaded.failure)
        : hook
          ? async (): Promise<Response> => {
              let own: Response
              try {
                own = unlessError(await hook({ ctx: base, resolve: run }))
              } catch (e) {
                own = await failed(e)
              }
              return loc && own.headers.get('location') !== sent ? localized(own, base) : own
            }
          : (): Promise<Response> => run(base)
    const at = { app, ctx: base, status: 200 }
    const response = ownAnswer(
      request,
      await inRequest(at, platform, loaded, waitFor, answer, failed, deferred),
      loaded,
      fromCookie,
    )
    at.status = response.status
    // One that is whole already can't break, and a page tells of its own regions.
    if (!bodies.has(response))
      watchBody(platform, response, (e) => report(e, base, 'stream', at.status, BROKEN_ANSWER))
    return response
  }

  /** Redirects to the page in this locale, and `Vary` for a route's pages whose locale was detected (`loc`). */
  function localized(response: Response, ctx: HookContext, loc?: Resolution): Response {
    const rules = i18n as NonNullable<typeof i18n>
    const location = asciiAddress(response.headers.get('location') ?? '')
    const page = (response.headers.get('content-type') ?? '').startsWith('text/html')
    const vary = page ? loc?.vary : undefined
    if (!(location.startsWith('/') && response.status >= 300 && response.status < 400) && !vary)
      return response
    const out = isUpgrade(response)
      ? response
      : inPlaceOf(response, new Response(response.body, response))
    if (location.startsWith('/') && response.status >= 300 && response.status < 400)
      out.headers.set('location', redirectTo(rules, location, ctx, !loc, slashes))
    if (vary) for (const v of vary) out.headers.append('vary', v)
    if (vary && localePages?.has(ctx.request)) out.headers.set('cache-control', 'private, no-store')
    return out
  }

  async function dispatch(
    base: HookContext,
    headers: Headers,
    loc?: Resolution,
  ): Promise<Response> {
    const { request, url } = base
    // Realtime channels: after hooks (auth, `ctx.locals`), before routes.
    const channel = routes.channel(url.pathname, base.platform)
    if (channel) {
      answeredBy.set(request, channelRules)
      return channelResponse(pages, base, headers, pubsub, channel.name, channel.mod)
    }
    const builtin = routes.builtin(request, url.pathname)
    if (builtin) {
      const response = new Response(request.method === 'HEAD' ? null : builtin.body, { headers })
      response.headers.set('content-type', builtin.type)
      response.headers.set('cache-control', CACHE_BUILTIN)
      return response
    }
    const routePath = loc?.path ?? url.pathname
    // A `handle` may pass a context of its own on, with another address: its `path` is that one's too.
    if (base.path !== routePath)
      Object.defineProperty(base, 'path', { value: routePath, enumerable: true })
    let found: Found | null
    try {
      found = routes.find(base, loc)
    } catch (e) {
      // `/blog/%E0`: a malformed escape in a param is the client's error (400), as in Rust.
      if (!(e instanceof URIError)) throw e
      return elsewhere(error(400, 'Malformed URL'), base, headers, routePath)
    }
    if (!found) return elsewhere(notFound(), base, headers, routePath)
    // The request's context itself, not a copy: a spread would read every getter on it, and the request id is one
    // so that a request nobody logs or reports draws none.
    const ctx: HookRequestContext = withPluginValues(
      Object.assign(base, {
        params: found.params,
        search: {},
        route: routeInfo(found.route),
      }),
    )
    const { route, versioned } = found
    if (versioned !== undefined) versionedPaths?.set(request, versioned)
    if (reports) routeOfRequest.set(request, route.pattern)
    const record = observed(request)
    if (record) record.route = route.pattern
    // How far the request comes through the route's checks: an error page shows no more than they allow.
    let access: Access | undefined
    let came = (): Access | undefined => access
    const read = request.method === 'GET' || request.method === 'HEAD'
    // Beside an endpoint that answers no GET, the page is the one answer there is, whatever `Accept` says.
    const wantsPage =
      route.page !== undefined &&
      ((read && (wantsHtml(request) || (route.endpoint !== undefined && !route.endpoint.GET))) ||
        (request.method === 'POST' && !!route.page.action && !route.endpoint?.POST))
    if (wantsPage && loc?.vary) localePages?.set(request, loc)
    // The route's rules (RFC 0019 §7): the config's path rules, its layouts', its own, its method's. An endpoint
    // `api.version` picked has its version's route, so its rules, and the config's for either path.
    const own = rulesFor(route, targetOf(route, request.method, wantsPage), routePath, versioned)
    answeredBy.set(request, own)
    /**
     * The endpoint's operation for this method; `null` for a page. Known before anything answers: the search's
     * 400 and a timeout's 504 are the endpoint's answers too, as on the Rust runtime.
     */
    const operation: Operation | undefined | null =
      route.endpoint && !wantsPage ? operationOf(route.endpoint, request.method) : null
    // The page or the endpoint. Its `after` hooks see every answer, also those before its guards and `before` hooks.
    const leaf = route.endpoint && !wantsPage ? route.endpoint : route.page
    // A page and an endpoint at one URL: `Accept` picks the answer, an error too, so caches must key on it.
    const negotiated = read && route.page !== undefined && route.endpoint?.GET !== undefined
    const keyed = (response: Response): Response =>
      negotiated ? varyOn(response, 'Accept') : response
    const failed = async (e: unknown, letIn: Access | undefined): Promise<Response> =>
      keyed(await fromThrown(pages, e, ctx, headers, route, letIn))
    const routed = async (): Promise<Response> => {
      try {
        if (leaf?.search !== undefined) {
          const parsed = await typedSearch(app, route, leaf.search, url.searchParams)
          if ('response' in parsed) return withHeaders(parsed.response, headers)
          ctx.search = parsed.value
        }
        // A page at a URL without its locale: to the reader's locale's URL.
        if (
          wantsPage &&
          loc?.notFound &&
          i18n?.o.pages &&
          (loc.path !== url.pathname || !i18n.o.routing.startsWith('prefix'))
        )
          return await elsewhere(notFound(), base, headers, routePath)
        if (wantsPage && loc?.redirect) {
          const to = new Response(null, {
            status: loc.status ?? 302,
            headers: { location: loc.redirect, 'cache-control': 'no-store' },
          })
          if (loc.vary) for (const v of loc.vary) to.headers.append('vary', v)
          return to
        }
        if (!read && !route.endpoint && (request.method !== 'POST' || !route.page?.action))
          throw refusal(headers, 405, 'Method Not Allowed', {
            allow: route.page?.action ? 'GET, HEAD, POST' : 'GET, HEAD',
          })
        const limits = limitsOf(app, code, own, routePath, versioned)
        if (limits.length > 0) {
          const refused = await applyLimits(code, limits, ctx, route.id, headers)
          if (refused) throw refused
        }
        // A missing credential is a 401 before the guards and hooks that would verify it, and before `bodyLimit`:
        // the check reads headers only, a body without `Content-Length` is not read for a client that may not call
        // the operation, and that client learns nothing of its limits (as Fastify, whose auth runs in `onRequest`,
        // before the body is parsed and its limit checked).
        const denied = operation && unauthorized(apiOptions, operation, ctx)
        if (denied) return withHeaders(denied, headers)
        // A form posted to an endpoint from another site (CSRF; JSON can't be sent cross-site without CORS) next: it
        // carries the visitor's cookies, so it passes the 401 when the scheme is a cookie. Like the 401 it reads
        // headers only, so it is refused before its body is read and before any guard or hook of the app runs.
        if (csrf && route.endpoint && !wantsPage && isForm(request) && crossSite(ctx, trusted)) {
          ctx.audit('csrf.refused', { path: ctx.url.pathname })
          throw refusal(headers, 403, 'Cross-site form submission')
        }
        // `bodyLimit`: a body over it is refused before anything of the app reads it.
        if (own.bodyLimit !== undefined) {
          const limited = await limitBody(ctx.request, own.bodyLimit)
          if (!limited) throw refusal(headers, 413, 'Payload Too Large', { connection: 'close' })
          ctx.request = limited
        }
        bodyInput(ctx.request)
        // The plugins (RFC 0031) enter here, after what refuses a request on its headers alone (429, 401, the CSRF
        // 403, 413): a refused request runs nothing of theirs. Their rules are the route rules' own levels.
        const entering = app.plugins?.enter(ctx, own)
        const entered = entering && (await entering)
        if (entered) return withHeaders(entered, headers)
        const checks = checksOf(app, route.ruleLayouts ?? route.layouts, leaf)
        if (checks.some((check) => 'guard' in check)) guarded.add(request)
        access = { checks, asked: 0, passed: 0 }
        const asking = ask(route, ctx, access, dev)
        const early = asking && (await asking)
        if (early) return withHeaders(early, headers)
        // Somebody may be refused here: what lets this request in is not asked by a cache in front of the app.
        const gated = asking !== undefined
        const setting = leaf?.idempotent
        const once = (run: () => Promise<Response>) => runOnce(retry, ctx, route.id, setting, run)
        if (route.endpoint && !wantsPage) {
          // Headers the hooks set (a rotated session cookie…) go on the endpoint's answer too.
          const endpoint = route.endpoint
          withCodecs(ctx)
          // An endpoint `api.version` picked is answered for this request alone: the cache keys on the URL.
          const fromCache =
            versioned === undefined
              ? cachedRoute(route, ctx, headers, endpoint, own, gated)
              : undefined
          if (fromCache) return await cached.serve(fromCache, ctx, headers)
          const run = () => checkedAnswer(app, route, endpoint, ctx, headers, own.cache)
          return withHeaders(await (setting ? once(run) : run()), headers)
        }
        const fromCache = cachedRoute(route, ctx, headers, undefined, own, gated)
        if (fromCache) return await cached.serve(fromCache, ctx, headers)
        const page = route.page
        if (!page) throw refusal(headers, 405, 'Method Not Allowed')
        return await once(() =>
          renderPage(pages, page, route.layouts, ctx, headers, route.loading, own.cache),
        )
      } catch (e) {
        return failed(e, access)
      }
    }
    // `timeout`: past it, the 504 error page; the route's work goes on, its answer unused. Either is the
    // endpoint's answer: its operation's `Deprecation`, `Sunset` and `Vary` on the version header. The time is up, so
    // nothing more is asked for the error page: a request still at its checks was not let in.
    const response = endpointAnswer(
      keyed(
        own.timeout === undefined
          ? await routed()
          : await within(routed(), own.timeout, () => {
              const letIn = access && admitted(access) ? access : undefined
              came = () => letIn
              return failed(error(504, 'Gateway Timeout'), letIn)
            }),
      ),
      operation,
      apiOptions?.version?.header,
    )
    const after = hooksOf(
      app.hooks?.after,
      route.ruleLayouts ?? route.layouts,
      layoutAfter,
      leaf?.after,
    )
    let out = response
    if (after.length > 0)
      try {
        out = await timed(request, 'hooks', () => runAfter(after, ctx, response))
      } catch (e) {
        out = await failed(e, came())
      }
    // The plugins' `after` hooks (RFC 0031), outside the app's: those that entered, last first.
    return app.plugins ? app.plugins.leave(ctx, out, (e) => failed(e, came())) : out
  }

  const onInit = app.hooks?.init
  const init =
    onInit &&
    new Starting(
      async (from) => void unlessError(await onInit(from)),
      (e, first) => {
        // In development it goes on to the dev server, whose page shows it.
        if (dev) throw e
        if (first) console.error('[fyrqo] init failed:', e)
      },
    )
  /** The CORS of a preflight: its path's, and the route's for the method it asks about. */
  const preflightCors = (request: Request, platform: unknown): Spec.CorsOptions | undefined => {
    const url = new URL(request.url)
    url.pathname = canonicalPath(url.pathname, slashes)
    if (routes.channel(url.pathname, platform)) return channelRules.cors || undefined
    const path = i18n?.rt.resolveLocale(i18n.o, { url: url.href }).path ?? url.pathname
    let found: Found | null
    try {
      // Under `api.version`, the route a request with these headers gets: a browser's preflight has no version
      // header, so the default version's.
      found = routes.at(request, path, platform)
    } catch {
      found = null
    }
    const asked = (request.headers.get('access-control-request-method') ?? '').toUpperCase()
    const route = found?.route ?? null
    const target = route?.endpoint && Reflect.get(route.endpoint, asked) ? asked : 'page'
    return rulesFor(route, target, path, found?.versioned).cors || undefined
  }
  // Not async: a request that asks for none of what `respondTo` looks at has one layer less.
  const respond: Handler = (request, platform) =>
    (init && !init.done) || dev || request.method === 'OPTIONS' || observeOf(platform)
      ? respondTo(request, platform)
      : answer(request, platform)
  const respondTo = async (request: Request, platform: unknown): Promise<Response> => {
    // On hosts that never call `init` first (Workers, functions), the first request runs it.
    const refused = init && !init.done && (await init.refusal(envOf(platform), platform))
    if (refused) return refused
    // A preflight is not a request of the app's: nothing to time or route, as on the Rust runtime.
    const corsAsked = code.cors?.isPreflight(request) ? preflightCors(request, platform) : undefined
    if (corsAsked && code.cors) return code.cors.preflight(request, corsAsked)
    const record = observe(request, platform, dev)
    const response = await answer(request, platform)
    return record ? withObserved(response, record) : response
  }
  const answer = async (request: Request, platform: unknown): Promise<Response> => {
    try {
      const nonce = nonces?.nonce()
      let response = finish(request, await handle(request, platform, nonce), tag)
      response = navigationRedirect(request, withAddress(response), otherSession.has(request))
      const own = answeredBy.get(request)
      const tags = own?.revalidate?.tags
      if (
        cdnTag &&
        tags &&
        tags.length > 0 &&
        (request.method === 'GET' || request.method === 'HEAD')
      )
        response = withCdnTags(response, cdnTag, tags)
      const rules = routeHeaderRules(headerRules, own)
      if (rules.length > 0)
        response = withHeaderRules(
          request,
          response,
          rules,
          nonce && nonces ? { value: nonce, apply: nonces.applyNonce } : undefined,
          resolvedPaths.get(request),
          versionedPaths?.get(request),
        )
      if (ahead) response = clearPagesAhead(request, response)
      const page = localePages?.get(request)
      if (i18n && page) {
        localePages?.delete(request)
        response = i18n.rt.localeResponse(
          i18n.o,
          request,
          page,
          response,
          field(platform, 'allowLocaleCookie') !== false && !prerenders({ request, platform }),
        )
      }
      if (reports && checkPage) reportChanges(app, reports, checkPage, request, response, platform)
      // The route's CORS, else its path's (a request no route answered).
      const allowed = own
        ? own.cors
        : rulesFor(
            null,
            'page',
            resolvedPaths.get(request) ?? canonicalPath(new URL(request.url).pathname, slashes),
          ).cors
      return allowed && code.cors ? code.cors.withCors(request, response, allowed) : response
    } catch (e) {
      if (e instanceof Response) return e
      if (clientGone(e, request)) return goneResponse(request, dev)
      if (dev) console.error('[fyrqo]', e)
      else logError(platform, 'a request failed', e)
      // Still with the security headers: an error page is a page.
      const failed = plainError(500, dev && e instanceof Error ? e.message : 'Something went wrong')
      return headerRules.length > 0
        ? withHeaderRules(
            request,
            failed,
            headerRules,
            undefined,
            resolvedPaths.get(request),
            versionedPaths?.get(request),
          )
        : failed
    }
  }
  respond.served = isServed
  respond.page = (request, address, platform) => {
    const path = i18n ? i18n.rt.pageAt(i18n.o, address).path : address
    const kind = routes.kind(path)
    // No route has it: a file of the app's own (`public/`). The route lists are about routes, the languages about pages.
    if (!kind) return { path: address }
    if (!isServed(path, platform)) return null
    return i18n && kind === 'page' ? pageFile(i18n, request, address, platform) : { path }
  }
  if (jobs) respond.jobs = jobs
  if (app.channels) respond.closeChannels = () => closeChannels(app.channels ?? {})
  if (init) respond.init = (env) => init.run(env)
  if (app.workers) respond.workers = app.workers
  respond.failed = (error, where, what) => {
    const at = askedOf(app)
    if (at) report(error, at.ctx, where, at.status, what)
    return at !== undefined
  }
  // Before the first request is handled, the app's stores may be bindings of this `env`.
  const stores = (env: Record<string, unknown>) => {
    bindings ??= env
    return contextStores(data)
  }
  const { ready } = app.hooks ?? {}
  if (ready) respond.ready = async (env) => void unlessError(await ready({ env, ...stores(env) }))
  // `onStart` and `onStop` (RFC 0031 §5): passed in by an app that has them, so one without bundles none of it.
  return app.lifecycle?.(respond, app, stores) ?? respond
}

export type {
  App,
  AppOptions,
  AuditSink,
  Handle,
  HandleError,
  Handler,
  HookContext,
  Hooks,
  Init,
  Ready,
  ResponseChecker,
  SearchParser,
} from './app-types.ts'
export {
  defer,
  error,
  HttpError,
  json,
  notFound,
  redirect,
  type TypedResponse,
} from './responses.ts'
