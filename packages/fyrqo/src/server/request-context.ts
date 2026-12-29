/** Request identity, origin checks, deployment visibility and reporting hooks. */

import { parseTraceparent, processEnv, readEnv } from '#config'
import { ENV_ROUTES_EXCLUDE, ENV_ROUTES_INCLUDE, REQUEST_ID_HEADER } from '#config/defaults'
import { isRequestId, sentHeader } from '#config/http'
import { logError, logLine } from '#config/log'
import type { Maybe } from '#config/maybe'
import { deployLists, type RouteLists, routeKept, servedByAll } from '#config/paths'
import type { AuditEvent, RequestContext } from '#router'
import type { App, HookContext } from './app-types.ts'
import { inBackground } from './background.ts'
import { missingBuiltin } from './builtins.ts'
import { platformOf } from './context-parts.ts'
import { clientGone } from './disconnect.ts'
import type { idempotencyCode } from './idempotency.ts'
import { isTelling, telling } from './in-request.ts'
import { field, platformEnv } from './platform.ts'

/** The client's address: the host's (through trusted proxies), else Cloudflare's header on Cloudflare. */
export function clientAddress(request: Request, platform: unknown): string | undefined {
  const own = field(platform, 'clientAddress')
  if (typeof own === 'string') return own
  // `request.cf` exists only on Cloudflare, which sets this header itself.
  return Reflect.has(request, 'cf')
    ? (request.headers.get('cf-connecting-ip') ?? undefined)
    : undefined
}

/**
 * `ctx.session.id` of a session the visitor already has, or `undefined` (sessions off, or a new one: its id would be
 * different on each request until the cookie comes back).
 */
export function sessionId(ctx: RequestContext): string | undefined {
  try {
    return ctx.session.isNew ? undefined : ctx.session.id
  } catch {
    return undefined
  }
}

/** A retry is scoped to the route and visitor. The route may override the plugin's retention. */
export function runOnce(
  retry: ReturnType<(typeof idempotencyCode)['replays']> | undefined,
  ctx: RequestContext,
  routeId: string,
  setting: import('#router').EndpointModule['idempotent'],
  run: () => Maybe<Response>,
): Maybe<Response> {
  if (!setting) return run()
  if (!retry) throw missingBuiltin('idempotency', 'idempotent')
  const visitor = sessionId(ctx) ?? clientAddress(ctx.request, platformOf(ctx)) ?? ''
  return retry(ctx, `${routeId}:${visitor}`, setting, async () => run())
}

/** The trace id the server gave the request (`server.telemetry`), if any. */
export function traceIdOf(platform: unknown): string | undefined {
  const id = field(field(platform, 'trace'), 'traceId')
  return typeof id === 'string' ? id : undefined
}

/** The request's id: the host's, a valid `X-Request-Id`, the trace id of `traceparent`, or a new one. */
export function requestIdOf(request: Request, platform: unknown): string {
  const own = field(platform, 'requestId')
  if (typeof own === 'string' && own) return own
  const given = request.headers.get(REQUEST_ID_HEADER)
  if (given && isRequestId(given)) return given
  return parseTraceparent(request.headers.get('traceparent'))?.traceId ?? crypto.randomUUID()
}

/** What a plain HTML `<form>` can send, and a body without a type. Whatever follows the `;` says nothing of that. */
const FORM_TYPE =
  /^\s*(?:application\/x-www-form-urlencoded|multipart\/form-data|text\/plain)?\s*(?:;|$)/i

/** A request a plain HTML `<form>` could send from another site. */
export function isForm(request: Request): boolean {
  const { method } = request
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false
  return FORM_TYPE.test(sentHeader(request, 'content-type') ?? '')
}

let toldHttps = false

/**
 * Sent from another site. A browser that says so itself (`Sec-Fetch-Site`, which no page can set) is believed: it knows
 * the address of the site, and a server behind a proxy may not. The `Origin` of the page decides for the others.
 */
export function crossSite(ctx: RequestContext, trusted: string[] = []): boolean {
  const { headers } = ctx.request
  const origin = headers.get('origin')
  if (origin !== null && trusted.includes(origin)) return false
  if (!toldHttps && ctx.url.protocol === 'http:' && origin === `https://${ctx.url.host}`) {
    toldHttps = true
    console.warn(
      `[fyrqo] the browser is at ${origin} and this server sees ${ctx.url.origin}: a proxy in front ends HTTPS. Set \`server.trustProxy\` to the number of proxies, and let them send \`X-Forwarded-Proto\`. Until then \`ctx.url\` has the wrong address, channels open no WebSocket, and older browsers cannot post forms.`,
    )
  }
  const site = headers.get('sec-fetch-site')
  if (site === 'same-origin' || site === 'none') return false
  return site === 'cross-site' || (origin !== null && origin !== ctx.url.origin)
}

export const wantsHtml = (request: Request): boolean =>
  (request.headers.get('accept') ?? '').includes('text/html')

/**
 * What `init`, `onStart` and `onStop` get as `env`: the host's bindings, else, on a host that passes none (a function
 * on Node), the variables of the process.
 */
export function envOf(platform: unknown): Record<string, unknown> {
  return { ...(platformEnv(platform) ?? processEnv()) }
}

/** An audit event as its log line. What JSON has no form for never stops the request: a BigInt is its digits. */
function auditLine(entry: AuditEvent): string {
  const digits = (_key: string, value: unknown): unknown =>
    typeof value === 'bigint' ? String(value) : value
  try {
    return JSON.stringify({ audit: entry }, digits)
  } catch (e) {
    return JSON.stringify({ audit: { ...entry, details: { error: `not JSON: ${e}` } } })
  }
}

export function requestObservers(app: App) {
  /** An audit event to `audit` in the hooks, else one JSON line in the log. */
  const writeAudit = (
    event: string,
    details: Record<string, unknown>,
    requestId: string,
    ip: string | null,
    locals: Record<string, unknown>,
    platform: unknown,
  ): void => {
    const traceId = traceIdOf(platform)
    const u = locals.user
    const id: unknown = u && typeof u === 'object' ? Reflect.get(u, 'id') : u
    const entry: AuditEvent = {
      event,
      at: new Date().toISOString(),
      requestId,
      ip,
      user:
        typeof id === 'bigint'
          ? String(id)
          : typeof id === 'string' || typeof id === 'number'
            ? id
            : null,
      details,
      ...(traceId ? { traceId } : {}),
    }
    const sink = app.hooks?.audit
    if (!sink) {
      logLine(platform, auditLine(entry), 'info')
      return
    }
    inBackground(
      platform,
      () => sink(entry),
      (e) => {
        logError(platform, 'audit failed', e, { requestId })
        // The hook lost it: the log still has the event.
        logLine(platform, auditLine(entry), 'error')
      },
    )
  }
  /** Logs an unexpected error and tells `handleError`, which can't break the answer. */
  const report = (
    error: unknown,
    ctx: HookContext,
    where: 'request' | 'stream' | 'regenerate' | 'error-page' | 'background' | 'channel',
    status: number,
    label: string,
  ): void => {
    // A stream, or work beside the answer, that ends with its client: not the app's error (a request's is answered in
    // `fromThrown`).
    if ((where === 'stream' || where === 'background') && clientGone(error, ctx.request)) return
    const { requestId } = ctx
    const platform = platformOf(ctx)
    if (app.options?.dev) console.error(`[fyrqo] ${label} (request ${requestId}):`, error)
    else
      logError(platform, label, error, {
        requestId,
        traceId: traceIdOf(platform),
        route: ctx.route.id ?? undefined,
        where,
        status,
      })
    const hook = app.hooks?.handleError
    if (!hook || isTelling()) return
    inBackground(
      platform,
      () => telling(() => hook({ error, ctx, status, where })),
      (e) => logError(platform, 'handleError failed', e, { requestId }),
    )
  }

  return { report, writeAudit }
}

export function routeAvailability(app: App) {
  // What this deployment serves: the build's lists (`backend.routes`), narrowed by `FYRQO_ROUTES_INCLUDE` /
  // `FYRQO_ROUTES_EXCLUDE` (a platform binding, else the process env). Read once; a binding per platform.
  const built = app.options?.routes
  const fromProcess = deployLists(readEnv(ENV_ROUTES_INCLUDE), readEnv(ENV_ROUTES_EXCLUDE))
  const listsFor = (platform: unknown): RouteLists | undefined => {
    const env = platformEnv(platform)
    const include = env?.[ENV_ROUTES_INCLUDE]
    const exclude = env?.[ENV_ROUTES_EXCLUDE]
    if (typeof include !== 'string' && typeof exclude !== 'string') return fromProcess
    return deployLists(
      typeof include === 'string' ? include : undefined,
      typeof exclude === 'string' ? exclude : undefined,
    )
  }
  const anyLists = built !== undefined || fromProcess !== undefined
  const plain = new Map<string, boolean>(
    app.routes.map(({ pattern }) => [
      pattern,
      !anyLists || servedByAll([built, fromProcess], pattern),
    ]),
  )
  /** True if this deployment serves `path`. */
  const isServed = (path: string, platform: unknown): boolean => {
    const deployed = listsFor(platform)
    // The addresses of the routes themselves, for the lists that stay.
    if (deployed === fromProcess) {
      const known = plain.get(path)
      if (known !== undefined) return known
    }
    return (!anyLists && deployed === undefined) || servedByAll([built, deployed], path)
  }
  /** Whether a page is served at all: when the lists leave none, every error is JSON. */
  const pagesServed = (platform: unknown): boolean => {
    const deployed = listsFor(platform)
    if (!anyLists && deployed === undefined) return true
    return app.routes.some(
      (r) => r.page !== undefined && routeKept(built, r.pattern) && routeKept(deployed, r.pattern),
    )
  }

  return { isServed, pagesServed }
}
