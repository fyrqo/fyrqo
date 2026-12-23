/** Route metadata and execution of layout guards, hooks and endpoint handlers. */
import {
  CHANNEL_PREFIX,
  REALTIME_HEARTBEAT,
  REALTIME_MAX_MESSAGE_BYTES,
  REALTIME_TRANSPORTS,
} from '#config/defaults'
import { CLOUDFLARE_CHANNELS_BINDING } from '#config/defaults-hosts'
import type { PubSub } from '#data'
import { channelsNamespace, forwardChannel } from '#realtime/cloudflare'
import { type ChannelModule, serveChannel, type UpgradeWebSocket } from '#realtime/server'
import {
  type After,
  type Before,
  type EndpointModule,
  type Guard,
  type HookRequestContext,
  type LayoutModule,
  type RequestContext,
  type RouteDef,
  type RouteInfo,
  runBefore,
  withPluginValues,
} from '#router'
import { isAnswer, unlessError } from '#router/answers'
import { answerFor, bodies, codecsOf } from '#router/codecs'
import type * as Spec from '#spec'
import type { Access } from './access.ts'
import { rateLimiter } from './app-options.ts'
import type { App, HookContext } from './app-types.ts'
import type { BuiltinCode } from './builtins.ts'
import { waitUntil } from './cache.ts'
import { ANY_ROUTE, type ReportTarget } from './inventory.ts'
import { timed } from './observe.ts'
import { fromThrown, type PageContext } from './pages.ts'
import { platformEnv } from './platform.ts'
import { clientAddress, crossSite, sessionId } from './request-context.ts'
import { HttpError, withHeaders } from './responses.ts'
import type { securityCode } from './security.ts'

const ENDPOINT_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const

/** The context of a request no route matched (an error page for it): no params, `ctx.route.id` is `null`. */
export const NO_ROUTE: RouteInfo = Object.freeze({ id: null })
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
    keep: (work) => waitUntil(platform, work),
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

/** Apply matched limits before body parsing. A refusal carries only the limiter's response headers. */
export async function applyLimits(
  code: BuiltinCode,
  limits: Limits,
  ctx: RequestContext,
  routeId: string,
  headers: Headers,
): Promise<Response | undefined> {
  const limiter = rateLimiter(code)
  const limited = await limiter.check(
    limits,
    ctx.kv,
    (key) =>
      (key === 'session' ? sessionId(ctx) : undefined) ?? clientAddress(ctx.request, ctx.platform),
    Date.now(),
  )
  if (limited.retryAfter !== undefined) {
    ctx.audit('rate.limited', { route: routeId })
    return limiter.refuse(limited)
  }
  for (const [k, v] of limited.headers) headers.append(k, v)
  return undefined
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

/** What a route asks of a request, its layouts' first: the guards, then the `before` hooks. */
export function accessTo(
  app: App,
  route: RouteDef,
  leaf: { guard?: Guard; before?: readonly Before[] } | undefined,
): Access {
  const layouts = route.ruleLayouts ?? route.layouts
  const guards: Guard[] = []
  for (const l of layouts) if (l.guard) guards.push(l.guard)
  if (leaf?.guard) guards.push(leaf.guard)
  const before = hooksOf(app.hooks?.before, layouts, layoutBefore, leaf?.before)
  return { guards, before, asked: 0, passed: 0 }
}

/** Runs the route's guards; `undefined` (not a promise) when it has none, the common case. */
export function guard(
  route: RouteDef,
  ctx: RequestContext,
  access: Access,
): Promise<Response | undefined> | undefined {
  return access.guards.length > 0
    ? timed(ctx.request, 'guard', () => runGuards(route, ctx, access))
    : undefined
}

/**
 * The route's guards, outermost layout first, then the page's or endpoint's own: the first that refuses answers.
 * `false` is a 403. An answer counts the same returned or thrown: an error renders the error page.
 */
async function runGuards(
  route: RouteDef,
  ctx: RequestContext,
  access: Access,
): Promise<Response | undefined> {
  for (const g of access.guards) {
    access.asked++
    let refusal: Response | HttpError | undefined
    try {
      const result = unlessError(await g(ctx))
      if (result === false) refusal = new HttpError(403, 'Forbidden')
      else if (result instanceof Response) refusal = result
    } catch (e) {
      if (!isAnswer(e)) throw e
      refusal = e
    }
    if (refusal) {
      ctx.audit('guard.denied', { route: route.id, status: refusal.status })
      if (refusal instanceof Response) return refusal
      throw refusal
    }
    access.passed++
  }
  return undefined
}

/**
 * An endpoint's answer, with the `cache` of its rules when neither the handler nor a hook gave a `Cache-Control`.
 * `set`: the headers they set through `ctx`, which the caller puts on the answer.
 */
async function answerEndpoint(
  mod: EndpointModule,
  ctx: RequestContext,
  set: Headers,
  cache: string | undefined,
): Promise<Response> {
  const response = await callEndpoint(mod, ctx)
  if (cache === undefined || response.headers.has('cache-control') || set.has('cache-control'))
    return response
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
export async function checkedAnswer(
  app: App,
  route: RouteDef,
  mod: EndpointModule,
  ctx: RequestContext,
  set: Headers,
  cache: string | undefined,
): Promise<Response> {
  const response = await answerEndpoint(mod, ctx, set, cache)
  const method = ctx.request.method
  return app.checkResponse && method !== 'HEAD'
    ? app.checkResponse(Reflect.get(mod, method), `${method} ${route.pattern}`, response)
    : response
}

async function callEndpoint(mod: EndpointModule, ctx: RequestContext): Promise<Response> {
  const method = ctx.request.method as (typeof ENDPOINT_METHODS)[number] | 'HEAD'
  const fn = method === 'HEAD' ? mod.GET : mod[method]
  if (!fn) {
    const allow = ENDPOINT_METHODS.filter((m) => mod[m]).join(', ')
    return new Response('Method Not Allowed', { status: 405, headers: { allow } })
  }
  const out = unlessError(await timed(ctx.request, 'handler', async () => fn(ctx)))
  // Data rather than a `Response`: written by `Accept`, when the app has `codecs`.
  const codecs = out instanceof Response ? undefined : codecsOf(ctx)
  return codecs ? codecs.respond(out) : answerFor(out, ctx.request)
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
    const early = await timed(ctx.request, 'hooks', () => runBefore(before, ctx))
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
  if (crossSite(ctx, trusted)) return new Response('Cross-site channel connection', { status: 403 })
  // Opening a connection runs the hooks a route would: `src/hooks.ts`'s `before`, then the channel's own. An
  // SSE session's frames (POST) belong to a connection they let through.
  const refused =
    request.method === 'GET' ? await channelHooks(pages, ctx, mod, headers) : undefined
  if (refused) return refused
  // Cloudflare Workers with the channels Durable Object: the room's object serves it.
  const ns = channelsNamespace(platformEnv(base.platform), CLOUDFLARE_CHANNELS_BINDING)
  if (ns) return forwardChannel(ns, name, request, url, ctx.locals)
  const upgrade = (base.platform as { upgradeWebSocket?: UpgradeWebSocket } | undefined)
    ?.upgradeWebSocket
  return serveChannel({
    name,
    mod,
    request,
    url,
    locals: ctx.locals,
    platform: ctx.platform,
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
