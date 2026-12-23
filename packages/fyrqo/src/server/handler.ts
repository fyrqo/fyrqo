import {
  BACKGROUND_MAX_TASKS,
  CACHE_BUILTIN,
  CSRF,
  ETAG,
  INVALID_SEARCH,
  LANG,
  TRAILING_SLASH,
} from '#config/defaults'
import { wantsNonce } from '#config/headers'
import { END_KEY, SESSION_KEY, STORES_KEY, URL_KEY, WAIT_UNTIL_KEY } from '#config/keys'
import { BROKEN_ANSWER, logError } from '#config/log'
import { canonicalPath, normalizedPath, trailingSlash } from '#config/paths'
import { createData, createPubSub, createQueue, deferredKv } from '#data'
import { closeChannels } from '#realtime/server'
import {
  type Cookies,
  contextStores,
  type HookRequestContext,
  hostPlatform,
  type Locale,
  type RequestContext,
  requestLocals,
  runAfter,
  withPluginValues,
} from '#router'
import { unlessError } from '#router/answers'
import { bindCodecs, bindErrors, bodies, buffered } from '#router/codecs'
import { folderParams } from '#router/match'
import { verifyHookLists } from '#router/rules'
import type * as Spec from '#spec'
import { installStoreSync } from '#store/sync'
import { type Access, admitted, ask, checksOf } from './access.ts'
import { builtinCode } from './app-options.ts'
import type { App, Handler, HookContext } from './app-types.ts'
import { waitUntil } from './cache.ts'
import { cdnCode, withCdnTags } from './cdn.ts'
import { checkCodecs, requestCodecs } from './codecs.ts'
import { type Operation, operationOf, unauthorized } from './contract.ts'
import { cookieNamed, createCookies, headerSetter } from './cookies.ts'
import { corsCode } from './cors.ts'
import { clientGone, goneResponse } from './disconnect.ts'
import { pagesAhead } from './document.ts'
import { answerElsewhere } from './elsewhere.ts'
import { etagCode } from './etag.ts'
import { type I18nRuntime, pageFile, requestLocale } from './i18n.ts'
import { idempotencyCode } from './idempotency.ts'
import { appJobs, envReader, noJobs } from './jobs.ts'
import { observe, observed, timed, withObserved } from './observe.ts'
import { configureFetch } from './outbound.ts'
import { fromThrown, renderPage } from './pages.ts'
import { field, platformEnv, platformTls, watchBody } from './platform.ts'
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
  withCookie,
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
  NO_ROUTE,
  reportChanges,
  routeInfo,
  routeOfRequest,
  unrouted,
} from './route-handler.ts'
import { type Found, routeFinder } from './routing.ts'
import { jsonInput, limitBody, routeHeaderRules, rulesOf, targetOf, within } from './rules.ts'
import { requestScope, runInRequest } from './runtime.ts'
import { securityCode } from './security.ts'
import { type LoadedSession, noSession, sessionsCode } from './session.ts'
import { Starting } from './starting.ts'
import { isUpgrade } from './upgrade.ts'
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
  verifyHookLists(app.routes, app.hooks, app.channels)
  // `server.fetch`: the limits of the app's own `fetch` calls (`./outbound.ts`).
  configureFetch(app.options?.fetch)
  const dev = app.options?.dev ?? false
  const cors = app.options?.cors || null
  // Without rules from the build (an app made by hand), no headers: security headers are sent only when asked for.
  const headerRules = app.options?.headers ?? []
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
  const data = createData(app.options?.data, () => bindings, app.hooks?.drivers)
  // The broker between instances (`drivers.pubsub`), if the app has one: `sync` stores and channel rooms use it.
  const pubsub = createPubSub(app.hooks?.drivers, () => bindings)
  installStoreSync(pubsub)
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
    jobs: app.jobs,
    options: app.options?.jobs,
    data,
    hasDb: app.options?.data?.db !== undefined || app.hooks?.drivers?.db !== undefined,
    queue: createQueue(app.hooks?.drivers, () => bindings),
    bindings: () => bindings,
    bind: (platform) => {
      bindings = platformEnv(platform) ?? bindings
    },
    hooks: app.hooks,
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
  /** `api`: the security schemes and versions requests are checked and routed by (RFC 0019). */
  const apiOptions = app.options?.api
  const retry = code.idempotency?.(apiOptions, code.idempotencyTtl)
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
  /** The requests by their scopes: an error that reaches the server in place of the app finds its own. */
  const asked = new WeakMap<object, { ctx: HookContext; status: number }>()
  const hook = app.hooks?.handle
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
    const defer = (task: PromiseLike<unknown> | (() => unknown)): void => {
      const run = Promise.resolve()
        .then(async () => unlessError(await (typeof task === 'function' ? task() : task)))
        .catch((e) => report(e, base, 'background', 200, 'deferred work failed'))
        .finally(() => {
          pending--
        })
      if (++pending > deferMax) waitFor.push(run)
      waitUntil(platform, run)
    }
    const reading = sessions
      ? code.sessions?.read(
          (name) => cookieNamed(cookieHeader, name),
          sessions,
          platform,
          dev,
          audit,
          sessionStore,
        )
      : undefined
    const loaded = reading instanceof Promise ? await reading : reading
    const base: HookContext = {
      request,
      url,
      // Whatever the host passed (or nothing); its shape is the generated `Platform`.
      platform: hostPlatform(platform),
      tls: platformTls(platform),
      locals,
      route: NO_ROUTE,
      audit,
      defer,
      setHeader: headerSetter(headers),
      ...contextStores(data),
      // A configured locale (resolution only returns those), or the app's `lang`.
      locale: (loc?.locale ?? app.options?.lang ?? LANG) as Locale,
      get cookies() {
        jar ??= createCookies(request, headers)
        return jar
      },
      // Read when used: a request that never touches its session makes none.
      get session() {
        return loaded ? loaded.session : noSession
      },
      get requestId() {
        return idOf()
      },
      get jobs() {
        return jobs ? jobs.client(platform, idOf()) : noJobs
      },
    }
    // Set, not spread in: no object made per request for a CSP that is off.
    if (nonce) base.nonce = nonce
    if (hook) routes.ahead(base, loc)
    // Not async where they only hand a promise on: each async layer costs every request more microtasks.
    const run = loc
      ? async (ctx: HookContext): Promise<Response> =>
          localized(await dispatch(ctx, headers, loc), ctx, loc)
      : (ctx: HookContext): Promise<Response> => dispatch(ctx, headers, loc)
    const failed = (e: unknown, sent = headers): Promise<Response> =>
      fromThrown(pages, e, unrouted(base), sent, null)
    const answer =
      loaded && 'failure' in loaded
        ? (): Promise<Response> => failed(loaded.failure)
        : hook
          ? async (): Promise<Response> => {
              try {
                return unlessError(await hook({ ctx: base, resolve: run }))
              } catch (e) {
                return failed(e)
              }
            }
          : (): Promise<Response> => run(base)
    const at = { ctx: base, status: 200 }
    const response = await inRequest(at, platform, loaded, waitFor, answer, failed)
    at.status = response.status
    // One that is whole already can't break, and a page tells of its own regions.
    if (!bodies.has(response))
      watchBody(platform, response, (e) => report(e, base, 'stream', at.status, BROKEN_ANSWER))
    return response
  }

  /**
   * Runs a request's answer in its scope: one instance of each store for its hooks, guards, loaders, actions,
   * endpoints and renders (made here, so a render's copy of the scope shares it), the session's part only when there
   * is one. Waits for the deferred work past `app.deferMaxTasks`, then writes the session. When that fails, the answer
   * is an error's, with none of the headers of the first: they may say that somebody signed in.
   */
  async function inRequest(
    at: { ctx: HookContext; status: number },
    platform: unknown,
    loaded: LoadedSession | undefined,
    waitFor: readonly Promise<unknown>[],
    answer: () => Promise<Response>,
    failed: (e: unknown, sent: Headers) => Promise<Response>,
  ): Promise<Response> {
    const data = new Map<unknown, unknown>()
    data.set(URL_KEY, at.ctx.url)
    data.set(STORES_KEY, new Map())
    data.set(WAIT_UNTIL_KEY, (task: Promise<unknown>) => waitUntil(platform, task))
    const ends = loaded ? new Set<() => void>() : undefined
    if (loaded) {
      // The loaded session, not the session: a `session` store reads it, so that a request without one makes none.
      data.set(SESSION_KEY, loaded)
      data.set(END_KEY, ends)
    }
    const scope = { data }
    asked.set(scope, at)
    const response = await runInRequest(scope, answer)
    if (waitFor.length > 0) await Promise.allSettled(waitFor)
    if (!loaded || !ends) return response
    try {
      // Before the session is written: `session`-scoped stores save into it.
      for (const end of ends) end()
      const committing = loaded.commit()
      const cookie = committing instanceof Promise ? await committing : committing
      return cookie ? withCookie(response, cookie) : response
    } catch (e) {
      return runInRequest(scope, () => failed(e, new Headers()))
    }
  }

  /** Redirects to the page in this locale, and `Vary` for pages whose locale was detected. */
  function localized(response: Response, ctx: HookContext, loc: Resolution): Response {
    const { o, rt } = i18n as NonNullable<typeof i18n>
    const location = response.headers.get('location')
    const vary = loc.vary && (response.headers.get('content-type') ?? '').startsWith('text/html')
    if (!(location?.startsWith('/') && response.status >= 300 && response.status < 400) && !vary)
      return response
    const out = isUpgrade(response)
      ? response
      : inPlaceOf(response, new Response(response.body, response))
    if (location?.startsWith('/') && response.status >= 300 && response.status < 400)
      out.headers.set(
        'location',
        rt.localizeHref(
          rt.linkOptions(o) as never,
          location,
          ctx.locale,
          ctx.locale,
          ctx.url.protocol,
        ),
      )
    if (vary) for (const v of loc.vary ?? []) out.headers.append('vary', v)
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
    const channel = routes.channel(url.pathname)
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
    const answered = async (): Promise<Response> => {
      // The route's `search` schema (the page's, else the endpoint's), as on the Rust runtime.
      const schema = leaf?.search
      if (schema !== undefined) {
        if (!app.parseSearch)
          throw new Error(`route ${route.id} exports \`search\`, but no parser was passed`)
        const strict = (app.options?.invalidSearch ?? INVALID_SEARCH) === '400'
        const parsed = await app.parseSearch(schema, url.searchParams, strict)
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
      jsonInput(ctx.request)
      // The plugins (RFC 0031) enter here, after what refuses a request on its headers alone (429, 401, the CSRF
      // 403, 413): a refused request runs nothing of theirs. Their rules are the route rules' own levels.
      const entering = app.plugins?.enter(ctx, own)
      const entered = entering && (await entering)
      if (entered) return withHeaders(entered, headers)
      const checks = checksOf(app, route.ruleLayouts ?? route.layouts, leaf)
      access = { checks, asked: 0, passed: 0 }
      const asking = ask(route, ctx, access, dev)
      const early = asking && (await asking)
      if (early) return withHeaders(early, headers)
      // Somebody may be refused here: what lets this request in is not asked by a cache in front of the app.
      const gated = asking !== undefined
      const once = (run: () => Promise<Response>) =>
        runOnce(retry, ctx, route.id, leaf?.idempotent, run)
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
        const res = await once(() => checkedAnswer(app, route, endpoint, ctx, headers, own.cache))
        return withHeaders(res, headers)
      }
      const fromCache = cachedRoute(route, ctx, headers, undefined, own, gated)
      if (fromCache) return await cached.serve(fromCache, ctx, headers)
      const page = route.page
      if (!page) throw refusal(headers, 405, 'Method Not Allowed')
      return once(() =>
        renderPage(pages, page, route.layouts, ctx, headers, route.loading, own.cache),
      )
    }
    const routed = async (): Promise<Response> => {
      try {
        return keyed(await answered())
      } catch (e) {
        return failed(e, access)
      }
    }
    // `timeout`: past it, the 504 error page; the route's work goes on, its answer unused. Either is the
    // endpoint's answer: its operation's `Deprecation`, `Sunset` and `Vary` on the version header. The time is up, so
    // nothing more is asked for the error page: a request still at its checks was not let in.
    const response = endpointAnswer(
      own.timeout === undefined
        ? await routed()
        : await within(routed(), own.timeout, () => {
            const letIn = access && admitted(access) ? access : undefined
            came = () => letIn
            return failed(error(504, 'Gateway Timeout'), letIn)
          }),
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
    if (routes.channel(url.pathname)) return channelRules.cors || undefined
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
  const respond: Handler = async (request, platform) => {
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
      let response = navigationRedirect(
        request,
        finish(request, await handle(request, platform, nonce), tag),
      )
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
          field(platform, 'allowLocaleCookie') !== false,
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
  const { channels } = app
  if (channels) respond.closeChannels = () => closeChannels(channels)
  if (init) respond.init = (env) => init.run(env)
  if (app.workers) respond.workers = app.workers
  respond.failed = (error, where, what) => {
    const scope = requestScope()
    const at = scope && asked.get(scope)
    if (at) report(error, at.ctx, where, at.status, what)
    return at !== undefined
  }
  // `onStart` and `onStop` (RFC 0031 §5): passed in by an app that has them, so one without bundles none of it.
  const life = app.lifecycle?.(respond, app, (env) => {
    // The app starts before the first request is handled: its stores may be bindings of this `env`.
    bindings ??= env
    return contextStores(data)
  })
  return life ?? respond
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
  ResponseChecker,
  SearchParser,
} from './app-types.ts'
export {
  type InlineScript,
  inlineScriptBodies,
  inlineScriptsOf,
  inlineStyleBodies,
} from './document.ts'
export {
  defer,
  error,
  HttpError,
  json,
  notFound,
  redirect,
  runtime,
  sleep,
  type TypedResponse,
} from './responses.ts'
