import { answersAtOnce } from '#config/at-once'
import { BACKGROUND_MAX_TASKS, CACHE_BUILTIN, CSRF, ETAG, TRAILING_SLASH } from '#config/defaults'
import { wantsNonce } from '#config/headers'
import { notShared } from '#config/http'
import { BROKEN_ANSWER, logError } from '#config/log'
import { type Maybe, unlessFailed, whenHere } from '#config/maybe'
import { canonicalPath } from '#config/paths'
import { createData, createPubSub, createQueue, deferredKv } from '#data'
import { channelSenders } from '#realtime/senders'
import { closeChannels } from '#realtime/server'
import { contextStores, type RequestContext, withPluginValues } from '#router'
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
import { platformOf } from './context-parts.ts'
import { cookieNamed } from './cookies.ts'
import { corsCode } from './cors.ts'
import { clientGone, goneResponse } from './disconnect.ts'
import { pagesAhead } from './document.ts'
import { answerElsewhere } from './elsewhere.ts'
import { etagCode } from './etag.ts'
import { pageFile, redirectTo, requestLocale } from './i18n.ts'
import { idempotencyCode } from './idempotency.ts'
import { askedOf, inRequest, type RequestScope } from './in-request.ts'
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
  keptByRule,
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
import { type Pass, type Plan, routePlans, through } from './route-plan.ts'
import { type Found, routeFinder } from './routing.ts'
import { routeHeaderRules, rulesOf, within } from './rules.ts'
import { keepInner } from './rust-request.ts'
import { securityCode } from './security.ts'
import { type LoadedSession, sessionsCode } from './session.ts'
import { useShelf } from './shelf.ts'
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

/** Why there is no answer at an address without a route. No app sees it, so one serves all: an error is slow to make. */
const NO_SUCH_ROUTE = notFound()

/**
 * Creates the request handler for an app: a plain `(Request) => Response`, runnable anywhere. Every built-in
 * plugin's code is there, used as the options ask (`cors`, `rateLimit`, `cdn`, `etag`, `security`).
 */
export function createHandler(app: App): Handler {
  return createAppHandler({
    workers: joinWorkers,
    shelf: useShelf,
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
  const trustedWith = (allowed: readonly string[] = []): string[] => [
    ...(app.options?.trustedOrigins ?? []),
    ...allowed.filter((o) => o !== '*'),
  ]
  const always = trustedWith(cors?.origins)
  /** The same, where the host may name the origins (`cors.originsEnv`). */
  const trusted = (platform: unknown): string[] =>
    cors?.originsEnv ? trustedWith(code.cors?.origins(cors, platform)) : always
  /** A channel's address answers the pages of every origin whose connections it takes, whatever its path's CORS says. */
  const channelOf = (origins: string[]): AnsweredBy => {
    const rules: Spec.RouteRules = { cors: origins.length > 0 && { origins, credentials: true } }
    return { rules, headers: routeHeaderRules(headerRules, rules) }
  }
  const channelAlways = channelOf(always)
  const byChannel = (platform: unknown): AnsweredBy =>
    cors?.originsEnv ? channelOf(trusted(platform)) : channelAlways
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
    rulesFor,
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
        if (!visit.toldBefore) visit.audit(event)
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
      : whenHere(reading, withLoaded, visit, nonce)
  }
  const withLoaded = (
    loaded: LoadedSession,
    visit: Visit,
    nonce: string | undefined,
  ): Maybe<Response> => {
    visit.loaded = loaded
    return answerVisit(visit, nonce)
  }

  /** Runs the hooks and the route in the request's scope. */
  function answerVisit(visit: Visit, nonce: string | undefined): Maybe<Response> {
    const ctx = requestContext(visit, contextStores(data), channelsFor(visit.platform))
    visit.ctx = ctx
    // Set, not spread in: no object made per request for a CSP that is off.
    if (nonce) ctx.nonce = nonce
    keepInner(ctx, visit)
    return whenHere(inRequest(app, ctx, visit, answerHere, failedEarly), asVisitors, visit, ctx)
  }

  /** The answer to a request that failed outside its route's own steps. */
  function failedEarly(
    visit: Visit,
    ctx: HookContext,
    e: unknown,
    sent: Headers,
  ): Promise<Response> {
    remember(visit)
    return fromThrown(pages, e, unrouted(ctx), sent, null)
  }

  function answerHere({ visit, ctx }: RequestScope): Maybe<Response> {
    const { loaded, loc } = visit
    if (loaded && 'failure' in loaded)
      return failedEarly(visit, ctx, loaded.failure, visit.headers.all)
    if (hook) return hooked(hook, visit, ctx)
    const answered = dispatch(ctx, visit, visit.pathname)
    return loc ? whenHere(answered, localized, ctx, loc) : answered
  }

  /** `given` as the visitor's own, where it is, and watched while it goes out. */
  function asVisitors(given: Response, visit: Visit, ctx: HookContext): Response {
    const response = ownAnswer(visit.request, given, visit.loaded, visit.fromCookie)
    // One that is whole already can't break, and a page tells of its own regions.
    if (!bodies.has(response)) watchAnswer(response, visit, ctx)
    return response
  }
  const watchAnswer = (response: Response, { platform }: Visit, ctx: HookContext): void =>
    watchBody(platform, response, (e) => report(e, ctx, 'stream', response.status, BROKEN_ANSWER))

  /** Runs `handle` of `src/hooks.ts` around the route. */
  async function hooked(run: Handle, visit: Visit, base: HookContext): Promise<Response> {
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
      own = await failedEarly(visit, base, e, visit.headers.all)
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
    const { request } = base
    const platform = platformOf(base)
    const { headers, loc } = visit
    // Realtime channels: after hooks (auth, `ctx.locals`), before routes.
    const channel = routes.channel(pathname, platform)
    if (channel) {
      if (request === visit.request) visit.answeredBy = byChannel(platform)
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
    return elsewhere(NO_SUCH_ROUTE, base, headers.all, routePath, !hook)
  }

  /** Answers with the route that was found: its checks, limits and hooks, and its page or endpoint. */
  function answerRoute(
    { route, params, versioned }: Found,
    base: HookContext,
    visit: Visit,
    path: string,
  ): Maybe<Response> {
    const { request } = base
    const { loc } = visit
    const ctx = withPluginValues(withRoute(base, params, routeInfo(route)))
    const mine = request === visit.request
    if (mine && apiOptions?.version) visit.versionedPath = versioned
    if (reports) routeOfRequest.set(request, route.pattern)
    const record = observed(request)
    if (record) record.route = route.pattern
    const { method } = request
    const read = method === 'GET' || method === 'HEAD'
    // `Accept` is read where it decides: between a page and an endpoint that answers GET, and for the reader's language.
    // Else the page is the one answer there is.
    const decides = route.endpoint ? route.endpoint.GET !== undefined : loc !== undefined
    const wantsPage =
      route.page !== undefined &&
      ((read && (!decides || wantsHtml(request))) ||
        (method === 'POST' && !!route.page.action && !route.endpoint?.POST))
    if (wantsPage && loc?.vary) localePages?.set(request, loc)
    if (wantsPage && loc?.notFound) remember(visit)
    const plan = plans(route, method, wantsPage, path, versioned)
    if (mine) visit.answeredBy = plan
    const pass: Pass = { visit, base, ctx, path, versioned, access: undefined }
    const answered = routed(plan, pass)
    const { timeout } = plan.rules
    return whenHere(
      timeout === undefined ? answered : inTime(answered, timeout, plan, pass),
      leaving,
      plan,
      pass,
    )
  }

  /**
   * `timeout`: past it, the 504 error page; the route's work goes on, its answer unused. Either is the endpoint's
   * answer: its operation's `Deprecation`, `Sunset` and `Vary` on the version header. The time is up, so nothing more is
   * asked for the error page: a request still at its checks was not let in.
   */
  const inTime = (
    answered: Maybe<Response>,
    timeout: number,
    plan: Plan,
    pass: Pass,
  ): Promise<Response> =>
    within(answered, timeout, () => {
      const access = pass.access && admitted(pass.access) ? pass.access : undefined
      pass.late = { access }
      return failedAt(plan, pass, error(504, 'Gateway Timeout'), access)
    })

  /** A page and an endpoint at one URL answer by `Accept`, and caches keep both apart. */
  const keyed = (response: Response, plan: Plan): Response =>
    plan.negotiated ? varyOn(response, 'Accept') : response

  /** What the route's steps and its page or endpoint answer, or the error page of what they threw. */
  function routed(plan: Plan, pass: Pass): Maybe<Response> {
    try {
      const answered = whenHere(through(plan, pass), keyed, plan)
      return answered instanceof Promise ? routedLater(answered, plan, pass) : answered
    } catch (e) {
      return failedAt(plan, pass, e, pass.access)
    }
  }
  const routedLater = (answered: Promise<Response>, plan: Plan, pass: Pass): Promise<Response> =>
    answered.catch((e) => failedAt(plan, pass, e, pass.access))

  /** The error page of a route, for a request that came as far as `letIn`. */
  const failedAt = async (
    plan: Plan,
    { visit, ctx }: Pass,
    e: unknown,
    letIn: Access | undefined,
  ): Promise<Response> =>
    keyed(await fromThrown(pages, e, ctx, visit.headers.all, plan.route, letIn), plan)

  /** The route's answer on its way out: past the `after` hooks, and those of the plugins. */
  function leaving(answered: Response, plan: Plan, pass: Pass): Maybe<Response> {
    const response = endpointAnswer(answered, plan.operation, apiOptions?.version?.header)
    return plan.after.length === 0 && !app.plugins ? response : pastHooks(response, plan, pass)
  }
  function pastHooks(response: Response, plan: Plan, pass: Pass): Maybe<Response> {
    const { ctx } = pass
    const failed = (e: unknown): Promise<Response> =>
      failedAt(plan, pass, e, pass.late ? pass.late.access : pass.access)
    const out =
      plan.after.length === 0
        ? response
        : unlessFailed(
            () => timed(pass.base.request, 'hooks', () => passAfter(plan.after, ctx, response)),
            failed,
          )
    // The plugins' `after` hooks (RFC 0031), outside the app's: those that entered, last first.
    const { plugins } = app
    return plugins ? whenHere(out, (last) => plugins.leave(ctx, last, failed)) : out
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
    if (routes.channel(url.pathname, platform)) return byChannel(platform).rules.cors || undefined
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
    if (corsAsked && code.cors) return code.cors.preflight(request, corsAsked, platform)
    const record = observe(request, platform, dev)
    if (record) return whenHere(answer(request, platform), withObserved, record)
    return answer(request, platform)
  }
  const answer = (request: Request, platform: unknown): Maybe<Response> => {
    let visit: Visit | undefined
    try {
      const nonce = nonces?.nonce()
      visit = new Visit(host, request, platform)
      const answered = whenHere(handle(visit, nonce), finished, visit, nonce)
      return answered instanceof Promise ? answeredLater(answered, visit) : answered
    } catch (e) {
      return crashed(request, platform, visit, e)
    }
  }
  const answeredLater = (answered: Promise<Response>, visit: Visit): Promise<Response> =>
    answered.catch((e) => crashed(visit.request, visit.platform, visit, e))

  /** The answer as it goes out: with its tag, and the headers and CORS of its rules, which come last. */
  function finished(answered: Response, visit: Visit, nonce: string | undefined): Response {
    const { request, platform, answeredBy, resolved } = visit
    let response = finish(request, answered, tag)
    response = navigationRedirect(request, withAddress(response), visit.otherSession)
    const own = answeredBy?.rules
    if (own?.cache !== undefined && notShared(own.cache)) response = keptByRule(response, own.cache)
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
    return allowed ? code.cors.withCors(request, response, allowed, platform) : response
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
  const sourceOf = (address: string): string =>
    i18n ? i18n.rt.pageAt(i18n.o, address).path : address
  respond.route = (address, env) => {
    const path = sourceOf(address)
    return isServed(path, { env }) ? routes.pattern(path) : undefined
  }
  respond.page = (request, address, platform) => {
    const path = sourceOf(address)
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
  if (app.shelf) respond.shelf = app.shelf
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
