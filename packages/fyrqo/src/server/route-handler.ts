/** Route metadata and execution of layout guards, hooks and endpoint handlers. */

import {
  CHANNEL_PREFIX,
  INVALID_SEARCH,
  REALTIME_HEARTBEAT,
  REALTIME_MAX_MESSAGE_BYTES,
  REALTIME_TRANSPORTS,
} from '#config/defaults'
import { CLOUDFLARE_CHANNELS_BINDING } from '#config/defaults-hosts'
import { given, type Maybe, whenHere } from '#config/maybe'
import type { PubSub } from '#data'
import { channelsNamespace, forwardChannel } from '#realtime/cloudflare'
import { visitorOf } from '#realtime/limits'
import { type ChannelModule, serveChannel, type UpgradeWebSocket } from '#realtime/server'
import {
  type After,
  type Before,
  type EndpointHandler,
  type EndpointModule,
  type HookRequestContext,
  type LayoutModule,
  type RequestContext,
  type RouteDef,
  withPluginValues,
} from '#router'
import { unlessError } from '#router/answers'
import { answerFor, bodies, codecsOf } from '#router/codecs'
import { passBefore } from '#router/hooks'
import type * as Spec from '#spec'
import { rateLimiter } from './app-options.ts'
import type { App, HookContext, SearchParser } from './app-types.ts'
import type { BuiltinCode } from './builtins.ts'
import { waitUntil } from './cache.ts'
import { NO_ROUTE } from './context.ts'
import { platformOf } from './context-parts.ts'
import { isResponse, noResponse } from './endpoint-answer.ts'
import { ANY_ROUTE, type ReportTarget } from './inventory.ts'
import { isTimed, timed } from './observe.ts'
import { fromThrown, type PageContext } from './pages.ts'
import { field, platformEnv } from './platform.ts'
import { clientAddress, crossSite, sessionId } from './request-context.ts'
import { type HttpError, refusal, withHeaders } from './responses.ts'
import type { securityCode } from './security.ts'

const ENDPOINT_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const
type EndpointMethod = (typeof ENDPOINT_METHODS)[number]
const known: ReadonlySet<string> = new Set(ENDPOINT_METHODS)
const isEndpointMethod = (method: string): method is EndpointMethod => known.has(method)

/** The context of a request no route matched (an error page for it): no params, `ctx.route.id` is `null`. */
export const unrouted = (base: HookContext): RequestContext =>
  withPluginValues({ ...base, params: {}, search: {}, route: NO_ROUTE })

/** `ctx.route` of a channel connection: the channel's path. */
const channelInfos = new Map<string, HookRequestContext['route']>()
export function channelInfo(name: string): HookRequestContext['route'] {
  let info = channelInfos.get(name)
  if (!info) {
    info = Object.freeze({ id: `${CHANNEL_PREFIX}${name}` })
    channelInfos.set(name, info)
  }
  return info
}

/** The route a request matched, for `security.report`. */
export const routeOfRequest = new WeakMap<Request, string>()

/** A page compared with the inventory, in the background: its text is read from a copy, never from the answer. */
export function reportChanges(
  app: App,
  options: Spec.SecurityReportOptions,
  check: typeof securityCode.checkPage,
  request: Request,
  response: Response,
  platform: unknown,
): void {
  if (!(response.headers.get('content-type') ?? '').startsWith('text/html')) return
  const own = bodies.get(response)
  let html: string | Promise<string> | undefined = typeof own === 'string' ? own : undefined
  // A streamed page: a copy of its body, read as the visitor's is sent.
  if (html === undefined && response.body && !response.bodyUsed)
    try {
      html = response.clone().text()
    } catch {
      html = undefined
    }
  const target: ReportTarget = {
    options,
    hook: app.hooks?.securityReport,
    platform,
  }
  const route = routeOfRequest.get(request) ?? ANY_ROUTE
  check(target, route, new URL(request.url).pathname, html, response.headers)
}

type Limits = readonly [string, Spec.RateLimitRule][]
const NO_LIMITS: Limits = []

/** The limits a request counts against: the app's for its path, then the one of its own rules. */
export function limitsOf(
  app: App,
  code: BuiltinCode,
  own: Spec.RouteRules,
  path: string,
  versioned?: string,
): Limits {
  const paths = app.options?.rateLimit
  if (!paths && !own.rateLimit) return NO_LIMITS
  const limits = rateLimiter(code).matching(paths, path, versioned)
  if (own.rateLimit) limits.push([own.rateLimit.name, own.rateLimit.rule])
  return limits
}

/** Whom a limit counts: the visitor's session when it goes by that and they have one, else their address. */
const limitedBy = (key: 'ip' | 'session', ctx: RequestContext): string | undefined =>
  (key === 'session' ? sessionId(ctx) : undefined) ?? clientAddress(ctx.request, platformOf(ctx))

/** Counts a request against its limits, before its body is parsed: the error for one that is over them. */
export async function applyLimits(
  code: BuiltinCode,
  limits: Limits,
  ctx: RequestContext,
  routeId: string,
  headers: Pick<Headers, 'append' | 'set'>,
): Promise<HttpError | undefined> {
  const counted = field(platformOf(ctx), 'counted')
  const limited = await rateLimiter(code).check(
    limits,
    ctx.kv,
    (key) => limitedBy(key, ctx),
    Date.now(),
    Array.isArray(counted) ? counted : undefined,
  )
  for (const [k, v] of limited.headers) headers.append(k, v)
  if (limited.retryAfter === undefined) return undefined
  ctx.audit('rate.limited', { route: routeId })
  return refusal(headers, 429, 'Too Many Requests', { 'retry-after': String(limited.retryAfter) })
}

/**
 * `ctx.search`: `params` as the route's `search` schema (the page's, else the endpoint's) reads them, or the 400 of a
 * query that does not match it, as on the Rust runtime.
 */
export function typedSearch(
  app: App,
  route: RouteDef,
  schema: unknown,
  params: URLSearchParams,
): ReturnType<SearchParser> {
  if (schema === undefined) return { value: {} }
  if (!app.parseSearch)
    throw new Error(`route ${route.id} exports \`search\`, but no parser was passed`)
  return app.parseSearch(schema, params, (app.options?.invalidSearch ?? INVALID_SEARCH) === '400')
}

/** `ctx.route` of a route: one object per route, made when first matched. */
const routeInfos = new WeakMap<RouteDef, HookRequestContext['route']>()
export function routeInfo(route: RouteDef): HookRequestContext['route'] {
  let info = routeInfos.get(route)
  if (!info) {
    info = Object.freeze({ id: route.pattern })
    routeInfos.set(route, info)
  }
  return info
}

/** `decodeURIComponent(s)`, or `s` itself when its escapes are malformed. */
export function decodedOr(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

const NO_HOOKS: readonly never[] = []
export const layoutBefore = (l: LayoutModule): readonly Before[] | undefined => l.before
export const layoutAfter = (l: LayoutModule): readonly After[] | undefined => l.after

/** The app's hooks, its layouts' (outermost first), then the route's; nothing made per request when there are none. */
export function hooksOf<T>(
  app: readonly T[] | undefined,
  layouts: readonly LayoutModule[],
  of: (l: LayoutModule) => readonly T[] | undefined,
  own: readonly T[] | undefined,
): readonly T[] {
  let out: T[] | undefined
  const add = (list: readonly T[] | undefined): void => {
    if (!list?.length) return
    if (out) out.push(...list)
    else out = [...list]
  }
  add(app)
  for (const l of layouts) add(of(l))
  add(own)
  return out ?? NO_HOOKS
}

/** The methods an endpoint, and a page beside it, answers. */
function allowOf(mod: EndpointModule, page: RouteDef['page']): string {
  // A page beside it answers what the endpoint does not.
  const byPage = (m: string): unknown => page && (m === 'GET' || (m === 'POST' && page.action))
  return ENDPOINT_METHODS.filter((m) => mod[m] || byPage(m)).join(', ')
}

/**
 * An endpoint's answer, with the `cache` of its rules when neither the handler nor a hook gave a `Cache-Control`.
 * `set`: the headers they set through `ctx`, which the caller puts on the answer.
 */
function answerEndpoint(
  { page }: RouteDef,
  mod: EndpointModule,
  ctx: RequestContext,
  set: Pick<Headers, 'has' | 'set'>,
  cache: string | undefined,
): Maybe<Response> {
  const asked = ctx.request.method === 'HEAD' ? 'GET' : ctx.request.method
  // A host may pass any name on as the method, and the module exports more than its handlers.
  const fn = isEndpointMethod(asked) ? mod[asked] : undefined
  if (!fn) throw refusal(set, 405, 'Method Not Allowed', { allow: allowOf(mod, page) })
  const answer = callEndpoint(fn, ctx)
  return cache === undefined ? answer : whenHere(answer, cachedAs, cache, set)
}

/** `response` with the `cache` of its rules, where nobody gave a `Cache-Control`. */
function cachedAs(response: Response, cache: string, set: Pick<Headers, 'has'>): Response {
  if (response.headers.has('cache-control') || set.has('cache-control')) return response
  try {
    response.headers.set('cache-control', cache)
    return response
  } catch {
    // An immutable response (a `fetch()` passed on): a copy takes the header.
    const copy = new Response(response.body, response)
    copy.headers.set('cache-control', cache)
    return copy
  }
}

/** An endpoint's answer, checked against the schema it declares when the app checks responses (in dev, say). */
export function checkedAnswer(
  app: App,
  route: RouteDef,
  mod: EndpointModule,
  ctx: RequestContext,
  set: Pick<Headers, 'has' | 'set'>,
  cache: string | undefined,
): Maybe<Response> {
  const answer = answerEndpoint(route, mod, ctx, set, cache)
  const { method } = ctx.request
  const check = app.checkResponse
  if (!check || method === 'HEAD') return answer
  return checkedBy(check, answer, Reflect.get(mod, method), `${method} ${route.pattern}`)
}
const checkedBy = (
  check: NonNullable<App['checkResponse']>,
  answer: Maybe<Response>,
  handler: unknown,
  where: string,
): Maybe<Response> => whenHere(answer, (response) => check(handler, where, response))

function callEndpoint(fn: EndpointHandler, ctx: RequestContext): Maybe<Response> {
  const returned: Maybe<unknown> = isTimed(ctx.request)
    ? timedCall(fn, ctx)
    : given(fn(ctx), asItIs)
  return whenHere(returned, answerWith, ctx)
}
const timedCall = (fn: EndpointHandler, ctx: RequestContext): Maybe<unknown> =>
  timed(ctx.request, 'handler', () => given(fn(ctx), asItIs))
const asItIs = (out: unknown): unknown => out

/** What an endpoint returned, as its answer. */
function answerWith(returned: unknown, ctx: RequestContext): Maybe<Response> {
  const out: unknown = unlessError(returned)
  if (isResponse(out)) return answerFor(out, ctx.request)
  // Data rather than a `Response`: written by `Accept`, when the app has `codecs`.
  const codecs = codecsOf(ctx)
  if (codecs) return codecs.respond(out)
  throw noResponse(ctx, out)
}

/** A channel connection's `before` hooks: the answer of one that refused it, else `undefined`. */
async function channelHooks(
  pages: PageContext,
  ctx: HookRequestContext,
  mod: ChannelModule,
  headers: Headers,
): Promise<Response | undefined> {
  const before = hooksOf(pages.app.hooks?.before, [], layoutBefore, mod.before)
  if (before.length === 0) return undefined
  try {
    const early = await timed(ctx.request, 'hooks', () => passBefore(before, ctx))
    return early && withHeaders(early, headers)
  } catch (e) {
    return fromThrown(pages, e, ctx, headers, null)
  }
}

/** Open a realtime channel after the origin check and both levels of request hooks. */
export async function channelResponse(
  pages: PageContext,
  base: HookContext,
  headers: Headers,
  pubsub: () => PubSub | undefined,
  name: string,
  mod: ChannelModule,
): Promise<Response> {
  const { app, trusted } = pages
  const { request, url } = base
  // Browsers send cookies with cross-site WebSockets and EventSources: refuse those.
  const ctx: HookRequestContext = withPluginValues(
    Object.assign(base, { params: {}, search: {}, route: channelInfo(name) }),
  )
  if (crossSite(ctx, trusted(platformOf(ctx))))
    return new Response('Cross-site channel connection', { status: 403 })
  // Opening a connection runs the hooks a route would: `src/hooks.ts`'s `before`, then the channel's own. An
  // SSE session's frames (POST) belong to a connection they let through.
  const refused =
    request.method === 'GET' ? await channelHooks(pages, ctx, mod, headers) : undefined
  if (refused) return refused
  // Cloudflare Workers with the channels Durable Object: the room's object serves it.
  const ns = channelsNamespace(platformEnv(base.platform), CLOUDFLARE_CHANNELS_BINDING)
  // Only the one who opens a connection is counted: its messages count as that visitor's.
  const visitor =
    request.method === 'GET' ? visitorOf(mod, (key) => limitedBy(key, ctx)) : undefined
  if (ns) return forwardChannel(ns, name, request, url, ctx.locals, visitor)
  const upgrade = (base.platform as { upgradeWebSocket?: UpgradeWebSocket } | undefined)
    ?.upgradeWebSocket
  return serveChannel({
    name,
    mod,
    request,
    url,
    locals: ctx.locals,
    visitor,
    platform: ctx.platform,
    waitUntil: (task) => waitUntil(platformOf(ctx), task),
    report: (error, fn) => pages.report(error, ctx, 'channel', 500, `channel ${name} ${fn}`),
    check: app.checkResponse !== undefined,
    upgrade,
    pubsub,
    ...(app.options?.realtime ? { options: app.options.realtime } : {}),
    defaults: {
      heartbeat: REALTIME_HEARTBEAT,
      maxMessageBytes: REALTIME_MAX_MESSAGE_BYTES,
      transports: REALTIME_TRANSPORTS,
    },
  })
}
