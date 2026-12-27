import { answersAtOnce } from '#config/at-once'
import { BACKGROUND_MAX_TASKS, CACHE_BUILTIN, CSRF, ETAG, TRAILING_SLASH } from '#config/defaults'
import { wantsNonce } from '#config/headers'
import { BROKEN_ANSWER, logError } from '#config/log'
import { type Maybe, unlessFailed, whenHere } from '#config/maybe'
import { canonicalPath } from '#config/paths'
import { createData, createPubSub, createQueue, deferredKv } from '#data'
import { channelSenders } from '#realtime/senders'
import { closeChannels } from '#realtime/server'
import {
  contextStores,
  type HookRequestContext,
  type RequestContext,
  withPluginValues,
} from '#router'
import { unlessError } from '#router/answers'
import { bindCodecs, bindErrors, bodies, buffered } from '#router/codecs'
import { passAfter } from '#router/hooks'
import { folderParams } from '#router/match'
import { verifyModules } from '#router/rules'
import type * as Spec from '#spec'
import { installStoreSync } from '#store/sync'
import { type Access, admitted } from './access.ts'
import { builtinCode } from './app-options.ts'
import type { App, Handle, Handler, HookContext } from './app-types.ts'
import { cdnCode, withCdnTags } from './cdn.ts'
import { checkCodecs, requestCodecs } from './codecs.ts'
import { requestContext, withRoute } from './context.ts'
import { cookieNamed } from './cookies.ts'
import { corsCode } from './cors.ts'
import { clientGone, goneResponse } from './disconnect.ts'
import { pagesAhead } from './document.ts'
import { answerElsewhere } from './elsewhere.ts'
import { etagCode } from './etag.ts'
import { pageFile, redirectTo, requestLocale } from './i18n.ts'
import { idempotencyCode } from './idempotency.ts'
import { type Asked, askedOf, inRequest } from './in-request.ts'
import { appChannels, appJobs } from './jobs.ts'
import { observe, observed, timed, withObserved } from './observe.ts'
import { configureFetch } from './outbound.ts'
import { fromThrown } from './pages.ts'
import { field, platformEnv, prerenders, watchBody } from './platform.ts'
import { rateLimitCode } from './rate-limit.ts'
import { envOf, requestObservers, routeAvailability, wantsHtml } from './request-context.ts'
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
  varyOn,
  withAddress,
  withHeaderRules,
} from './responses.ts'
import { routeCache } from './route-cache.ts'
import {
  channelResponse,
  reportChanges,
  routeInfo,
  routeOfRequest,
  unrouted,
} from './route-handler.ts'
import { type Pass, routePlans, through } from './route-plan.ts'
import { type Found, routeFinder } from './routing.ts'
import { routeHeaderRules, rulesOf, targetOf, within } from './rules.ts'
import { keepInner } from './rust-request.ts'
import { securityCode } from './security.ts'
import { type LoadedSession, sessionsCode } from './session.ts'
import { Starting } from './starting.ts'
import { isUpgrade } from './upgrade.ts'
import {
  type AnsweredBy,
  type Resolution,
  transportFailed,
  Visit,
  type VisitHost,
} from './visit.ts'
import { ownAnswer } from './visitor.ts'
import { joinWorkers } from './workers.ts'

// The shapes the build writes and both runtimes read come from `@fyrqo/spec` (generated with
// the Rust types). Only what can't be JSON (an app's own cache store) is added here.
export type { Builtin, ClientManifest, ClientNavigation } from '#spec'

export { etag } from './etag.ts'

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
  /** `security.cspNonce`: a nonce per request, in the policy and on Fyrqo's scripts. */
  const nonces = wantsNonce(headerRules) ? code.securityHeaders : undefined
  /** `security.report`: pages compared with the build's inventory, after the response. */
  const reports = app.options?.securityReport
  const checkPage = reports ? code.securityHeaders?.checkPage : undefined
  /** `app.etag`: a tag on buffered answers, and 304s. */
  const tag = (app.options?.etag ?? ETAG) ? code.etag : undefined
  const { writeAudit, report } = requestObservers(app)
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
  const readBodies =
    codecs &&
    ((ctx: RequestContext): void =>
      bindCodecs(ctx, requestCodecs(codecs, ctx.request, { json, buffered })))
  /** For the render of a copy that everybody gets, which is no request at work. */
  const withCodecs = <C extends RequestContext>(ctx: C): C => {
    bindErrors(ctx.request, (error, where) => transportFailed(report, ctx, error, where))
    readBodies?.(ctx)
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
  const byChannel: AnsweredBy = {
    rules: channelRules,
    headers: routeHeaderRules(headerRules, channelRules),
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
  /** What each route's requests pass. */
  const plans = routePlans({
    pages,
    code,
    headerRules,
    elsewhere,
    cache: { cached, cachedRoute },
    readBodies,
    retry: code.idempotency?.replays(apiOptions, code.idempotencyTtl),
  })
  const hook = app.hooks?.handle
  const host: VisitHost = {
    writeAudit,
    report,
    jobs,
    slashes,
    deferMax: app.options?.deferMaxTasks ?? BACKGROUND_MAX_TASKS,
    pending: 0,
    lang: app.options?.lang,
  }
  /** The session of a visit, in an app that has them: it needs only its own cookie, found without the jar. */
  const sessionFor = (visit: Visit): Maybe<LoadedSession> | undefined => {
    if (!sessions) return undefined
    const { request, platform } = visit
    const cookieHeader = request.headers.get('cookie')
    return code.sessions?.read(
      (name) => cookieNamed(cookieHeader, name),
      sessions,
      platform,
      dev,
      (event) => {
        visit.otherSession = true
        visit.audit(event)
      },
      sessionStore,
      owners,
    )
  }
  /** For the error page of an address without a route: it goes by the path that routes would. */
  const remember = ({ request, resolved }: Visit): void => {
    if (resolved !== undefined) resolvedPaths.set(request, resolved)
  }

  function handle(visit: Visit, nonce: string | undefined): Maybe<Response> {
    const { request, platform } = visit
    bindings = platformEnv(platform) ?? bindings
    const cron = visit.cron()
    if (cron) return cron
    if (visit.slashRedirect !== undefined)
      return redirect(visit.slashRedirect + visit.ownUrl.search, 308)
    // The locale, before hooks (they see `ctx.locale`); routes match the path without its prefix.
    if (i18n) visit.loc = requestLocale(i18n, request, visit.ownUrl, platform)
    if (visit.loc || visit.slashed || headerRules.length)
      visit.resolved = visit.loc?.path ?? visit.pathname
    // Read before hooks, so they and every loader see it; written to the response once it is ready.
    const reading = sessionFor(visit)
    return reading === undefined
      ? answerVisit(visit, nonce)
      : whenHere(reading, (loaded) => {
          visit.loaded = loaded
          return answerVisit(visit, nonce)
        })
  }

  /** Runs the hooks and the route in the request's scope. */
  function answerVisit(visit: Visit, nonce: string | undefined): Maybe<Response> {
    const { request, platform, loaded, loc } = visit
    const base = requestContext(visit, contextStores(data), channelsFor(platform))
    visit.ctx = base
    // Set, not spread in: no object made per request for a CSP that is off.
    if (nonce) base.nonce = nonce
    keepInner(base, visit)
    const at: Asked = { app, ctx: base, status: 200 }
    const failed = (e: unknown, sent = visit.headers.all): Promise<Response> => {
      remember(visit)
      return fromThrown(pages, e, unrouted(base), sent, null)
    }
    const answer = (): Maybe<Response> => {
      if (loaded && 'failure' in loaded) return failed(loaded.failure)
      if (hook) return hooked(hook, visit, base, failed)
      const answered = dispatch(base, visit, visit.pathname)
      return loc ? whenHere(answered, (response) => localized(response, base, loc)) : answered
    }
    return whenHere(inRequest(at, visit, answer, failed), (given) => {
      const response = ownAnswer(request, given, loaded, visit.fromCookie)
      at.status = response.status
      // One that is whole already can't break, and a page tells of its own regions.
      if (!bodies.has(response))
        watchBody(platform, response, (e) => report(e, base, 'stream', at.status, BROKEN_ANSWER))
      return response
    })
  }

  /** Runs `handle` of `src/hooks.ts` around the route. */
  async function hooked(
    run: Handle,
    visit: Visit,
    base: HookContext,
    failed: (e: unknown) => Promise<Response>,
  ): Promise<Response> {
    const { loc } = visit
    routes.ahead(base, loc)
    /** Where the route's answer leads: that is in the request's locale already. */
    let sent: string | null = null
    const resolve = async (ctx: HookContext): Promise<Response> => {
      const answered = await dispatch(ctx, visit, ctx.url.pathname)
      if (!loc) return answered
      const routed = localized(answered, ctx, loc)
      sent = routed.headers.get('location')
      return routed
    }
    let own: Response
    try {
      own = unlessError(await run({ ctx: base, resolve }))
    } catch (e) {
      own = await failed(e)
    }
    return loc && own.headers.get('location') !== sent ? localized(own, base) : own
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

  /** Answers with what is at `pathname`, the path of the address: a channel, a built-in page or a route. */
  function dispatch(base: HookContext, visit: Visit, pathname: string): Maybe<Response> {
    const { request, platform } = base
    const { headers, loc } = visit
    // Realtime channels: after hooks (auth, `ctx.locals`), before routes.
    const channel = routes.channel(pathname, platform)
    if (channel) {
      if (request === visit.request) visit.answeredBy = byChannel
      remember(visit)
      return channelResponse(pages, base, headers.all, pubsub, channel.name, channel.mod)
    }
    const builtin = routes.builtin(request, pathname)
    if (builtin) {
      const response = new Response(request.method === 'HEAD' ? null : builtin.body, {
        headers: headers.all,
      })
      response.headers.set('content-type', builtin.type)
      response.headers.set('cache-control', CACHE_BUILTIN)
      return response
    }
    const routePath = loc?.path ?? pathname
    // A `handle` may pass a context of its own on, with another address: its `path` is that one's too.
    if (hook && base.path !== routePath)
      Object.defineProperty(base, 'path', { value: routePath, enumerable: true })
    let found: Found | null
    try {
      found = routes.find(request, pathname, platform, loc)
    } catch (e) {
      // `/blog/%E0`: a malformed escape in a param is the client's error (400), as in Rust.
      if (!(e instanceof URIError)) throw e
      remember(visit)
      return elsewhere(error(400, 'Malformed URL'), base, headers.all, routePath, !hook)
    }
    if (found) return answerRoute(found, base, visit, routePath)
    remember(visit)
    return elsewhere(notFound(), base, headers.all, routePath, !hook)
  }

  /** Answers with the route that was found: its checks, limits and hooks, and its page or endpoint. */
  function answerRoute(
    { route, params, versioned }: Found,
    base: HookContext,
    visit: Visit,
    path: string,
  ): Maybe<Response> {
    const { request } = base
    const { loc, headers } = visit
    const ctx = withPluginValues(withRoute(base, params, routeInfo(route)))
    const mine = request === visit.request
    if (mine && apiOptions?.version) visit.versionedPath = versioned
    if (reports) routeOfRequest.set(request, route.pattern)
    const record = observed(request)
    if (record) record.route = route.pattern
    const { method } = request
    const read = method === 'GET' || method === 'HEAD'
    // Beside an endpoint that answers no GET, the page is the one answer there is, whatever `Accept` says.
    const wantsPage =
      route.page !== undefined &&
      ((read && (wantsHtml(request) || (route.endpoint !== undefined && !route.endpoint.GET))) ||
        (method === 'POST' && !!route.page.action && !route.endpoint?.POST))
    if (wantsPage && loc?.vary) localePages?.set(request, loc)
    if (wantsPage && loc?.notFound) remember(visit)
    // The route's rules (RFC 0019 §7): the config's path rules, its layouts', its own, its method's. An endpoint
    // `api.version` picked has its version's route, so its rules, and the config's for either path.
    const plan = plans(route, {
      rules: rulesFor(route, targetOf(route, method, wantsPage), path, versioned),
      method,
      wantsPage,
      versioned: versioned !== undefined,
    })
    if (mine) visit.answeredBy = plan
    const pass: Pass = { visit, base, ctx, path, versioned, access: undefined }
    const keyed = (response: Response): Response =>
      plan.negotiated ? varyOn(response, 'Accept') : response
    const failed = async (e: unknown, letIn: Access | undefined): Promise<Response> =>
      keyed(await fromThrown(pages, e, ctx, headers.all, route, letIn))
    let came = (): Access | undefined => pass.access
    const routed = (): Maybe<Response> =>
      unlessFailed(
        () => whenHere(through(plan, pass), keyed),
        (e) => failed(e, pass.access),
      )
    const { timeout } = plan.rules
    // `timeout`: past it, the 504 error page; the route's work goes on, its answer unused. Either is the
    // endpoint's answer: its operation's `Deprecation`, `Sunset` and `Vary` on the version header. The time is up, so
    // nothing more is asked for the error page: a request still at its checks was not let in.
    const answer =
      timeout === undefined
        ? routed()
        : within(routed(), timeout, () => {
            const letIn = pass.access && admitted(pass.access) ? pass.access : undefined
            came = () => letIn
            return failed(error(504, 'Gateway Timeout'), letIn)
          })
    return whenHere(answer, (answered) => {
      const response = endpointAnswer(answered, plan.operation, apiOptions?.version?.header)
      if (plan.after.length === 0 && !app.plugins) return response
      const out =
        plan.after.length === 0
          ? response
          : unlessFailed(
              () => timed(request, 'hooks', () => passAfter(plan.after, ctx, response)),
              (e) => failed(e, came()),
            )
      // The plugins' `after` hooks (RFC 0031), outside the app's: those that entered, last first.
      const { plugins } = app
      return plugins
        ? whenHere(out, (last) => plugins.leave(ctx, last, (e) => failed(e, came())))
        : out
    })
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
  const respondNow = (request: Request, platform: unknown): Maybe<Response> => {
    // On hosts that never call `init` first (Workers, functions), the first request runs it.
    if (init && !init.done)
      return init
        .refusal(envOf(platform), platform)
        .then((refused) => refused ?? respondTo(request, platform))
    return respondTo(request, platform)
  }
  const respondTo = (request: Request, platform: unknown): Maybe<Response> => {
    // A preflight is not a request of the app's: nothing to time or route, as on the Rust runtime.
    const corsAsked = code.cors?.isPreflight(request) ? preflightCors(request, platform) : undefined
    if (corsAsked && code.cors) return code.cors.preflight(request, corsAsked)
    const record = observe(request, platform, dev)
    const response = answer(request, platform)
    return record ? whenHere(response, (made) => withObserved(made, record)) : response
  }
  const answer = (request: Request, platform: unknown): Maybe<Response> => {
    let visit: Visit | undefined
    return unlessFailed(
      () => {
        const nonce = nonces?.nonce()
        const mine = new Visit(host, request, platform)
        visit = mine
        return whenHere(handle(mine, nonce), (response) => finished(mine, nonce, response))
      },
      (e) => crashed(request, platform, visit, e),
    )
  }

  /** The answer as it goes out: with its tag, and the headers and CORS of its rules, which come last. */
  function finished(visit: Visit, nonce: string | undefined, answered: Response): Response {
    const { request, platform, answeredBy, resolved } = visit
    let response = finish(request, answered, tag)
    response = navigationRedirect(request, withAddress(response), visit.otherSession)
    const own = answeredBy?.rules
    const tags = own?.revalidate?.tags
    if (
      cdnTag &&
      tags &&
      tags.length > 0 &&
      (request.method === 'GET' || request.method === 'HEAD')
    )
      response = withCdnTags(response, cdnTag, tags)
    const rules = answeredBy?.headers ?? headerRules
    if (rules.length > 0)
      response = withHeaderRules(
        request,
        response,
        rules,
        nonce && nonces ? { value: nonce, apply: nonces.applyNonce } : undefined,
        resolved,
        visit.versionedPath,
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
    if (!code.cors) return response
    // The route's CORS, else its path's (a request no route answered).
    const allowed = own
      ? own.cors
      : rulesFor(null, 'page', resolved ?? canonicalPath(new URL(request.url).pathname, slashes))
          .cors
    return allowed ? code.cors.withCors(request, response, allowed) : response
  }

  /** The answer to a request that failed where not even an error page could be made. */
  function crashed(
    request: Request,
    platform: unknown,
    visit: Visit | undefined,
    e: unknown,
  ): Response {
    if (e instanceof Response) return e
    if (clientGone(e, request)) return goneResponse(request, dev)
    if (dev) console.error('[fyrqo]', e)
    else logError(platform, 'a request failed', e)
    // Still with the security headers: an error page is a page.
    const failed = plainError(500, dev && e instanceof Error ? e.message : 'Something went wrong')
    if (headerRules.length === 0) return failed
    const { resolved, versionedPath } = visit ?? {}
    return withHeaderRules(request, failed, headerRules, undefined, resolved, versionedPath)
  }
  const respond: Handler = async (request, platform) => respondNow(request, platform)
  answersAtOnce.set(respond, respondNow)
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
