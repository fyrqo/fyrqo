import { parseTraceparent, readEnv } from '#config'
import {
  BACKGROUND_MAX_TASKS,
  CACHE_BUILTIN,
  CACHE_PAGE,
  CACHE_STATE_HEADER,
  CHANNEL_PREFIX,
  CLOUDFLARE_CHANNELS_BINDING,
  ENV_ROUTES_EXCLUDE,
  ENV_ROUTES_INCLUDE,
  ETAG,
  INVALID_SEARCH,
  ISLAND_PRELOAD,
  ISR_MAX_ENTRIES,
  ISR_SERVE_STALE,
  ISR_STALE_WHILE_REVALIDATE,
  type ISR_STATES,
  LANG,
  PRERENDER_HEADER,
  REALTIME_HEARTBEAT,
  REALTIME_MAX_MESSAGE_BYTES,
  REALTIME_TRANSPORTS,
  REDIRECT_STATUS,
  RENDER_TIMEOUT,
  REQUEST_ID_HEADER,
  SPECULATION_EAGERNESS,
  VIEWPORT,
} from '#config/defaults'
import {
  applyHeaderRules,
  applyNonce,
  type HeaderRule,
  inlineScripts,
  policyKey,
  securityRule,
  wantsNonce,
  withNonce,
} from '#config/headers'
import { isRequestId, noneMatch, varyWith } from '#config/http'
import {
  END_KEY,
  I18N_KEY,
  PREFS_KEY,
  SESSION_KEY,
  STATE_KEY,
  STORES_KEY,
  URL_KEY,
} from '#config/keys'
import { deployLists, type RouteLists, servedByAll } from '#config/paths'
import { serialize } from '#config/serial'
import { scriptJson } from '#config/text'
import { currentScope, type JSX, Suspense } from '#core'
import { createData } from '#data'
import { channelsNamespace, forwardChannel } from '#realtime/cloudflare'
import { type ChannelModule, serveChannel, type UpgradeWebSocket } from '#realtime/server'
import type {
  After,
  AuditEvent,
  Before,
  Boundary,
  Cookies,
  EndpointModule,
  ErrorProps,
  Fallback,
  Guard,
  HeadData,
  LayoutModule,
  LoadingModule,
  Locale,
  PageModule,
  Params,
  Platform,
  RequestContext,
  RouteDef,
} from '#router'
import { createMatcher, createPrefixMatcher, runAfter, runBefore } from '#router'
import type * as Spec from '#spec'
import type { ClientManifest, ClientNavigation } from '#spec'
import {
  type CacheEntry,
  type CacheStore,
  cacheKey,
  isrStore,
  notShared,
  registerStore,
  waitUntil,
} from './cache.ts'
import { cookieNamed, createCookies } from './cookies.ts'
import { checkCors, isPreflight, preflight, withCors } from './cors.ts'
import {
  htmlLang,
  type I18nRuntime,
  preferenceAttrs,
  readPreferences,
  seoTags,
  translateHead,
} from './i18n.ts'
import { idempotently } from './idempotency.ts'
import { field, platformEnv } from './platform.ts'
import { checkRateLimits, matchingRules, tooManyRequests } from './rate-limit.ts'
import {
  collectState,
  escapeHtml,
  type IslandUse,
  type RenderContext,
  type RenderStream,
  RenderTimeoutError,
  renderToStream,
  renderToStringAsync,
  runInRequest,
  SSRNode,
  SWAP_SCRIPT,
} from './runtime.ts'
import { type LoadedSession, noSession, requestSession, sessionConfig } from './session.ts'
import { isUpgrade } from './upgrade.ts'

// The shapes the build writes and both runtimes read come from `@fyrqo/spec` (generated with
// the Rust types). Only what can't be JSON (the ISR cache store) is added here.
export type { Builtin, ClientManifest, ClientNavigation } from '#spec'

export interface AppOptions extends Spec.AppOptions {
  /** Where pages with `revalidate` are cached. Default: in memory (`isr.maxEntries` pages per instance). TS runtime only. */
  cache?: CacheStore
}

/** What `handle` in `src/hooks.ts` receives: the request, before routing. */
export type HookContext = Omit<RequestContext, 'params' | 'search'>

/**
 * Parses a query string with a route module's `search` schema: the value for `ctx.search`, or
 * the response for an invalid one. The generated server entry passes `parseSearch` from
 * `@fyrqo/openapi` when a route exports `search`.
 */
export type SearchParser = (
  search: unknown,
  params: URLSearchParams,
  strict: boolean,
) =>
  | { value: Record<string, unknown> }
  | { response: Response }
  | Promise<{ value: Record<string, unknown> } | { response: Response }>

/**
 * Middleware, exported as `handle` from `src/hooks.ts`. Runs for every request (pages,
 * endpoints, errors): set `ctx.locals`, check auth, redirect, or change the response.
 *
 *   export const handle: Handle = async ({ ctx, resolve }) => {
 *     ctx.locals.user = await userFrom(ctx.request)
 *     const response = await resolve(ctx)
 *     response.headers.set('x-frame-options', 'DENY')
 *     return response
 *   }
 */
/**
 * `handleError` in `src/hooks.ts`: told of every unexpected error on the server (loaders, actions, endpoints,
 * rendering, streaming, regeneration, error pages), to report it (Sentry, your own system). What it returns is not
 * used, and an error it throws is logged, never shown.
 */
export type HandleError = (input: {
  error: unknown
  ctx: HookContext
  /** The status the visitor gets (500 for most; 200 when a streamed region or a regeneration failed). */
  status: number
  /** Where it happened. */
  where: 'request' | 'stream' | 'regenerate' | 'error-page' | 'background'
}) => unknown

export type Handle = (input: {
  ctx: HookContext
  resolve: (ctx: HookContext) => Promise<Response>
}) => Response | Promise<Response>

/**
 * `init` in `src/hooks.ts`: runs once before the first request is answered (connections, caches, checks). The
 * server's readiness check is 503 until it has finished; one that throws keeps the instance out of rotation.
 */
export type Init = (input: { env: Record<string, unknown> }) => unknown

/** `audit` in `src/hooks.ts`: where `ctx.audit` events go (your audit log, kept apart from the normal logs). */
export type AuditSink = (event: AuditEvent) => unknown

export interface Hooks {
  handle?: Handle
  /** Run for every route after routing, before the layouts' and the route's own (RFC 0019 §6). */
  before?: readonly Before[]
  /** Run on every route's response, after the route's and the layouts' own. */
  after?: readonly After[]
  handleError?: HandleError
  audit?: AuditSink
  init?: Init
}

export interface App {
  routes: RouteDef[]
  /** `src/hooks.ts`. */
  hooks?: Hooks
  /** Error pages for URLs that match no route, deepest folder first. */
  fallbacks?: Fallback[]
  /** Root not-found page without layouts. Prefer `+404` files (`fallbacks`). */
  notFound?: PageModule
  manifest: ClientManifest
  options?: AppOptions
  /** `src/channels/<name>.ts` modules, served at `/_fyrqo/ch/<name>`. */
  channels?: Record<string, ChannelModule>
  /** Parses `search` schemas of route modules into `ctx.search`. */
  parseSearch?: SearchParser
  /** Locale resolution and links (`@fyrqo/i18n/resolve`), when the app has `i18n`. */
  i18n?: I18nRuntime
}

export type Handler = ((request: Request, platform?: unknown) => Promise<Response>) & {
  /** Runs `init` from `src/hooks.ts` once (later calls get the same promise); servers call it at start. */
  init?(env?: Record<string, unknown>): Promise<void>
  /** Whether this deployment serves `path` (its route lists); servers ask it before a prerendered page. */
  served(path: string, platform?: unknown): boolean
}

type Resolution = ReturnType<I18nRuntime['resolveLocale']>

/** Throw from a loader, action or endpoint to respond with an HTTP error. */
export class HttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** Creates an `HttpError` to throw. */
export function error(status: number, message = 'Error'): HttpError {
  return new HttpError(status, message)
}

/** Creates a 404 `HttpError` to throw: renders the nearest `+404` page. */
export function notFound(message = 'Not found'): HttpError {
  return new HttpError(404, message)
}

/**
 * Returns a loader value that streams: the page is sent without waiting for it, and
 * `<Await value={data.x}>` inside a `<Suspense>` (or with a fallback) renders it when it arrives.
 */
export function defer<T>(promise: PromiseLike<T>): Promise<T> {
  return Promise.resolve(promise)
}

/**
 * Resolves with `value` after `ms` milliseconds. Portable: the Rust build uses the host's
 * timers, so demos and retries behave the same on both runtimes.
 */
export function sleep<T = undefined>(ms: number, value?: T): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value as T), ms))
}

/**
 * One function, two implementations: `ts` runs on the TS runtime (it may use npm packages),
 * `rust` names a `#[fyrqo::export]` function the Rust build calls instead.
 * `export const hash = runtime({ ts: (s: string) => bcrypt(s), rust: 'server::hash' })`
 */
export function runtime<F extends (...args: never[]) => unknown>(impls: {
  ts: F
  rust: string
}): F {
  return impls.ts
}

/** Creates a redirect `Response` to throw or return. */
export function redirect(
  location: string,
  status: 301 | 302 | 303 | 307 | 308 = REDIRECT_STATUS,
): Response {
  return new Response(null, { status, headers: { location } })
}

/** Responses whose whole body the handler holds, so it can tag them for conditional requests. */
const bodies = new WeakMap<Response, string>()

function buffered(body: string, init: ResponseInit): Response {
  const response = new Response(body, init)
  bodies.set(response, body)
  return response
}

/**
 * A `Response` that remembers the type of its JSON body, for the typed API client
 * (`createClient().get('/api/users/[id]')` reads it from the endpoint's return type). Types only.
 */
export interface TypedResponse<T> extends Response {
  readonly '~data'?: () => T
}

/** Creates a JSON `Response`; its body's type reaches the typed API client. */
export function json<T>(data: T, init: ResponseInit = {}): TypedResponse<T> {
  const headers = new Headers(init.headers)
  if (!headers.has('content-type')) headers.set('content-type', 'application/json; charset=utf-8')
  // Buffered: GET endpoints get an ETag and 304s too.
  return buffered(JSON.stringify(data), { ...init, headers })
}

const ENDPOINT_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const

function resolveHead(
  mod: { head?: unknown },
  ctx: RequestContext,
  data: unknown,
  into: HeadData,
): void {
  const h = (typeof mod.head === 'function' ? mod.head({ ...ctx, data }) : mod.head) as
    | HeadData
    | undefined
  if (!h) return
  if (h.title !== undefined) into.title = h.title
  if (h.description !== undefined) into.description = h.description
  if (h.meta) into.meta = [...(into.meta ?? []), ...h.meta]
  if (h.links) into.links = [...(into.links ?? []), ...h.links]
}

const tag = (name: string, attrs: Record<string, string>): string =>
  `<${name}${Object.entries(attrs)
    .map(([k, v]) => ` ${k}="${escapeHtml(v)}"`)
    .join('')}>`

const stateScript = (state: Record<string, unknown>, first: boolean): string =>
  `<script type="application/json" ${first ? 'id="fyrqo-state"' : 'data-fyrqo-state'}>${scriptJson(serialize(state))}</script>`

const loaderBody = (manifest: ClientManifest): string =>
  manifest.loader.replace(/<\/script/gi, '<\\/script')

const loaderScript = (app: App, async: boolean): string =>
  `<script type="module"${async ? ' async' : ''}>${loaderBody(app.manifest)}</script>`

/** The Speculation Rules of every page, or `undefined` when there are none (client navigation, dev, `prerender: false`). */
function speculationRules(o: AppOptions): string | undefined {
  // Client navigation fetches pages itself (on hover); browser prerendering would double the work.
  if (o.prerender === false || o.dev || clientNavigation(o)) return undefined
  return JSON.stringify({
    prerender: [
      {
        where: {
          and: [{ href_matches: '/*' }, { not: { selector_matches: '[data-no-prerender]' } }],
        },
        eagerness: o.prerender ?? SPECULATION_EAGERNESS,
      },
    ],
  })
}

/**
 * The bodies of every inline script a page of this build can have: what a Content Security Policy lists the hashes
 * of. The same for every page and request, so the policy is one string, computed at build time.
 */
export function inlineScriptBodies(manifest: ClientManifest, options: AppOptions = {}): string[] {
  const out = [SWAP_SCRIPT.slice('<script>'.length, -'</script>'.length)]
  if (manifest.loader) out.push(loaderBody(manifest))
  if (manifest.importMap) out.push(manifest.importMap)
  const rules = speculationRules(options)
  if (rules) out.push(rules)
  if (options.head) out.push(...inlineScripts(options.head))
  // Prerendered pages: preferences and the locale set before the first paint.
  if (options.preferences?.declared?.length) out.push(options.preferences.script)
  if (options.i18n?.script) out.push(options.i18n.script)
  out.push(...(manifest.beforePaint ?? []))
  return out
}

/** What a page adds to the document for its locale and the reader's preferences. */
interface PageExtras {
  /** Attributes of `<html>`, with their leading space. */
  html: string
  /** Inline scripts at the top of `<head>` (prerendered pages). */
  scripts: string
  /** Alternate, canonical and `og:locale` tags, after the page's links. */
  seo: string
}

function document(
  app: App,
  head: HeadData,
  body: string,
  islands: IslandUse[],
  state: Record<string, unknown> | null,
  extras: PageExtras | undefined,
  path: string,
  nonce: string | undefined,
): string {
  const tail =
    islands.length > 0
      ? (state ? stateScript(state, true) : '') + withNonce(loaderScript(app, false), nonce)
      : ''
  return `${documentStart(app, head, islands, false, extras, path, nonce)}${body}${tail}</body></html>`
}

/** The build marker for the page at `path`: the build, then its policy rules (`#1,3`) if any. */
function withPolicy(build: string, rules: readonly HeaderRule[] | undefined, path: string): string {
  const key = rules ? policyKey(rules, path) : ''
  return key ? `${build}#${key}` : build
}

/** Everything up to and including `<body>`. `streaming`: regions will follow the shell. */
function documentStart(
  app: App,
  head: HeadData,
  islands: IslandUse[],
  streaming: boolean,
  extras: PageExtras | undefined,
  path: string,
  nonce: string | undefined,
): string {
  const o = app.options ?? {}
  const nav = clientNavigation(o)
  const viewport = o.viewport ?? VIEWPORT
  let h = '<meta charset="utf-8">'
  if (viewport !== false) h += tag('meta', { name: 'viewport', content: viewport })
  // `security.sri`: the import map goes before any module loads, so `import()` of an island is checked too.
  const sri = app.manifest.integrity ?? {}
  const modules = islands.length > 0 || (nav !== null && app.manifest.router !== undefined)
  if (app.manifest.importMap && modules)
    h += withNonce(`<script type="importmap">${app.manifest.importMap}</script>`, nonce)
  const checked = (href: string): Record<string, string> =>
    sri[href] ? { integrity: sri[href] } : {}
  if (extras) h += withNonce(extras.scripts, nonce)
  // `app.beforePaint`, after Fyrqo's own (a module can read the attributes they set), before any stylesheet.
  // The nonce on the tag only: the script's own text is the module's.
  for (const script of app.manifest.beforePaint ?? [])
    h += `<script${nonce ? ` nonce="${nonce}"` : ''}>${script}</script>`
  h += `<title>${escapeHtml(head.title ?? '')}</title>`
  if (head.description) h += tag('meta', { name: 'description', content: head.description })
  for (const m of head.meta ?? []) h += tag('meta', m)
  for (const l of head.links ?? []) h += tag('link', l)
  if (extras) h += extras.seo
  const css = app.manifest.css
  let style = o.viewTransitions === false ? '' : '@view-transition{navigation:auto}'
  if (islands.length > 0 || nav || streaming) style += 'fyrqo-island{display:contents}'
  if (nav) style += 'fyrqo-outlet{display:contents}'
  if (streaming) style += 'fyrqo-suspense{display:contents}'
  if (css && 'inline' in css) style += css.inline
  if (style) h += `<style>${style.replace(/<\/style/gi, '<\\/style')}</style>`
  for (const href of app.manifest.fonts ?? [])
    h += tag('link', { rel: 'preload', href, as: 'font', type: 'font/woff2', crossorigin: '' })
  if (css && 'href' in css)
    h += tag('link', { rel: 'stylesheet', href: css.href, ...checked(css.href) })
  const preload = new Set<string>()
  for (const i of islands) {
    if (i.strategy !== 'load' || !(o.islands?.preload ?? ISLAND_PRELOAD)) continue
    preload.add(i.url)
    // The island's catalog chunk loads with it (`fyrqo/i18n`).
    if (i.catalog) preload.add(i.catalog)
  }
  for (const href of preload) h += tag('link', { rel: 'modulepreload', href, ...checked(href) })
  if (nav && app.manifest.router) {
    const { mode: _mode, ...settings } = nav
    h += tag('meta', {
      name: 'fyrqo-nav',
      content: JSON.stringify({
        ...settings,
        // A page under other path rules for its policies (CSP...) has its own marker: the
        // router loads it as a document, so the browser applies them.
        build: withPolicy(app.manifest.build ?? '', o.headers, path),
        ...(app.manifest.loading ? { loading: app.manifest.loading } : {}),
      }),
    })
    const integrity = sri[app.manifest.router]
    h += withNonce(
      `<script type="module" src="${escapeHtml(app.manifest.router)}"${integrity ? ` integrity="${integrity}"` : ''}></script>`,
      nonce,
    )
  }
  const rules = speculationRules(o)
  if (rules) h += withNonce(`<script type="speculationrules">${rules}</script>`, nonce)
  // The app's own head, from its config: trusted, so its scripts get the nonce too.
  if (o.head) h += withNonce(o.head, nonce)
  const html = extras ? extras.html : ` lang="${escapeHtml(o.lang ?? LANG)}"`
  return `<!doctype html><html${html}><head>${h}</head><body>${streaming ? withNonce(SWAP_SCRIPT, nonce) : ''}`
}

/** The client navigation settings, or `null` in document mode. */
function clientNavigation(o: AppOptions): ClientNavigation | null {
  const n = o.navigation
  if (!n || n === 'document') return null
  return n === 'client' ? { mode: 'client' } : n
}

function htmlResponse(html: string, status: number, headers: Headers): Response {
  headers.set('content-type', 'text/html; charset=utf-8')
  return buffered(html, { status, headers })
}

/** A weak ETag from the body: its length and a 32-bit FNV-1a hash. */
export function etag(body: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < body.length; i++) h = Math.imul(h ^ body.charCodeAt(i), 0x01000193)
  return `W/"${body.length.toString(36)}-${(h >>> 0).toString(36)}"`
}

/** Headers the framework set as defaults on a response, which `headers` rules may replace. */
const defaulted = new WeakMap<Response, Set<string>>()

/** The config's `headers` and `security` rules (see @fyrqo/config/headers), on a response. */
function withHeaderRules(
  request: Request,
  response: Response,
  rules: readonly Spec.HeaderRule[],
  nonce?: string,
): Response {
  const path = new URL(request.url).pathname
  const own = defaulted.get(response)
  const apply = (headers: Headers): void => {
    applyHeaderRules(headers, path, rules, own)
    if (nonce) applyNonce(headers, nonce)
  }
  try {
    apply(response.headers)
    return response
  } catch {
    // Headers of a `fetch` response or `Response.redirect` cannot change: copy them (not an upgrade's).
    if (isUpgrade(response)) return response
    const copy = new Response(response.body, response)
    apply(copy.headers)
    return copy
  }
}

/** The client's address: the host's (through trusted proxies), else Cloudflare's header on Cloudflare. */
function clientAddress(request: Request, platform: unknown): string | undefined {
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
function sessionId(ctx: RequestContext): string | undefined {
  try {
    return ctx.session.isNew ? undefined : ctx.session.id
  } catch {
    return undefined
  }
}

/** `ctx` without its nonce. */
function withoutNonce(ctx: RequestContext): RequestContext {
  const { nonce: _nonce, ...rest } = ctx
  return rest
}

/** The trace id the server gave the request (`server.telemetry`), if any. */
function traceIdOf(platform: unknown): string | undefined {
  const id = field(field(platform, 'trace'), 'traceId')
  return typeof id === 'string' ? id : undefined
}

/** The request's id: the host's, a valid `X-Request-Id`, the trace id of `traceparent`, or a new one. */
function requestIdOf(request: Request, platform: unknown): string {
  const own = field(platform, 'requestId')
  if (typeof own === 'string' && own) return own
  const given = request.headers.get(REQUEST_ID_HEADER)
  if (given && isRequestId(given)) return given
  return parseTraceparent(request.headers.get('traceparent'))?.traceId ?? crypto.randomUUID()
}

/** 16 random bytes, base64: a CSP nonce. */
function newNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return btoa(String.fromCharCode(...bytes))
}

/** ETag + 304 for pages (unless `app.etag` is off), and no body for HEAD, whatever the runtime does with it. */
function finish(request: Request, response: Response, tagged: boolean): Response {
  const method = request.method
  if (method !== 'GET' && method !== 'HEAD') return response
  const body = bodies.get(response)
  if (
    tagged &&
    body !== undefined &&
    response.status === 200 &&
    !response.headers.has('etag') &&
    !response.headers.get('cache-control')?.includes('no-store')
  ) {
    const tag = etag(body)
    response.headers.set('etag', tag)
    if (noneMatch(request.headers.get('if-none-match'), tag)) {
      const headers = new Headers(response.headers)
      headers.delete('content-length')
      return new Response(null, { status: 304, headers })
    }
  }
  if (method === 'HEAD' && response.body) {
    void response.body.cancel().catch(() => {})
    return new Response(null, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    })
  }
  return response
}

/** `response` with a `Set-Cookie` added (on a copy when its headers can't change: `Response.redirect`'s). */
function withCookie(response: Response, cookie: string): Response {
  try {
    response.headers.append('set-cookie', cookie)
    return response
  } catch {
    const copy = new Response(response.body, response)
    copy.headers.append('set-cookie', cookie)
    return copy
  }
}

function plainError(status: number, message: string, headers = new Headers()): Response {
  return htmlResponse(
    `<!doctype html><html lang="${LANG}"><head><meta charset="utf-8"><meta name="viewport" content="${VIEWPORT}"><title>${status}</title></head><body><h1>${status}</h1><p>${escapeHtml(message)}</p></body></html>`,
    status,
    headers,
  )
}

/** Adds `field` to the response's `Vary` unless it's there (or `*`). */
function varyOn(response: Response, field: string): Response {
  const vary = varyWith(response.headers.get('vary'), field)
  if (vary === null) return response
  try {
    response.headers.set('vary', vary)
    return response
  } catch {
    // Immutable headers (a fetched response): a copy that can carry it.
    if (isUpgrade(response)) return response
    const out = new Response(response.body, response)
    out.headers.set('vary', vary)
    const body = bodies.get(response)
    if (body !== undefined) bodies.set(out, body)
    return out
  }
}

/** Copies headers set during the request (cookies, etc.) onto a response thrown or returned early. */
function withHeaders(response: Response, headers: Headers): Response {
  if ([...headers].length === 0) return response
  if (isUpgrade(response)) {
    try {
      for (const [k, v] of headers)
        if (!response.headers.has(k) || k === 'set-cookie') response.headers.append(k, v)
    } catch {
      // immutable headers: the upgrade goes as is
    }
    return response
  }
  const merged = new Headers(response.headers)
  for (const [k, v] of headers) if (!merged.has(k) || k === 'set-cookie') merged.append(k, v)
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: merged,
  })
}

/** Sends the shell at once, then each Suspense region as it finishes. */
function streamResponse(
  app: App,
  head: HeadData,
  stream: RenderStream,
  ctx: RenderContext,
  status: number,
  headers: Headers,
  extras: PageExtras | undefined,
  path: string,
  nonce: string | undefined,
  onError: (e: unknown) => void,
): Response {
  const encoder = new TextEncoder()
  const sent = new Set<string>()
  /** State of stores first used since the last call. */
  const newState = (first: boolean): string => {
    const all = ctx.scope ? collectState(ctx.scope) : null
    if (!all) return ''
    const fresh = Object.fromEntries(Object.entries(all).filter(([id]) => !sent.has(id)))
    for (const id of Object.keys(fresh)) sent.add(id)
    return Object.keys(fresh).length > 0 ? stateScript(fresh, first) : ''
  }
  let loader = false
  /**
   * The island loader, once, after the first HTML that holds an island: a page without one sends no code for them.
   * `async`: islands wake up without waiting for the rest of the stream.
   */
  const wake = (): string => {
    if (loader || ctx.islands.length === 0) return ''
    loader = true
    return withNonce(loaderScript(app, true), nonce)
  }
  let open = true
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      // Once the client has gone, stop: never write to a closed stream.
      const write = (html: string): void => {
        if (open) controller.enqueue(encoder.encode(html))
      }
      write(
        `${documentStart(app, head, ctx.islands, true, extras, path, nonce)}${stream.shell}${newState(true)}${wake()}`,
      )
      try {
        for await (const chunk of stream.chunks) {
          if (!open) break
          write(chunk + newState(false) + wake())
        }
      } catch (e) {
        onError(e)
      }
      if (!open) return
      write('</body></html>')
      controller.close()
    },
    cancel() {
      open = false
    },
  })
  headers.set('content-type', 'text/html; charset=utf-8')
  // Proxies that buffer (nginx) would hold the shell back.
  headers.set('x-accel-buffering', 'no')
  return new Response(body, { status, headers })
}

/** A request a plain HTML `<form>` could send from another site. */
function isForm(request: Request): boolean {
  if (request.method === 'GET' || request.method === 'HEAD' || request.method === 'OPTIONS')
    return false
  const type = (request.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase()
  return (
    !type ||
    type === 'application/x-www-form-urlencoded' ||
    type === 'multipart/form-data' ||
    type === 'text/plain'
  )
}

/** Sent from another site: by `Origin`, or by `Sec-Fetch-Site` when there's no `Origin`. */
function crossSite(ctx: RequestContext, trusted: string[] = []): boolean {
  const origin = ctx.request.headers.get('origin')
  if (origin !== null) return origin !== ctx.url.origin && !trusted.includes(origin)
  return ctx.request.headers.get('sec-fetch-site') === 'cross-site'
}

const wantsHtml = (request: Request): boolean =>
  (request.headers.get('accept') ?? '').includes('text/html')

/** Creates the request handler for an app: a plain `(Request) => Response`, runnable anywhere. */
export function createHandler(app: App): Handler {
  const match = createMatcher(app.routes)
  const dev = app.options?.dev ?? false
  const cors = app.options?.cors || null
  // Without rules from the build (an app made by hand), the default security headers.
  const headerRules = app.options?.headers ?? [securityRule(undefined, 'production', [])]
  if (cors) checkCors(cors)
  /** `security.cspNonce`: a nonce per request, in the policy and on Fyrqo's scripts. */
  const nonces = wantsNonce(headerRules)
  /** An audit event to `audit` in the hooks, else one JSON line on the console. */
  const writeAudit = (
    event: string,
    details: Record<string, unknown>,
    requestId: string,
    ip: string | null,
    locals: Record<string, unknown>,
    traceId: string | undefined,
  ): void => {
    const u = locals.user
    const id: unknown = u && typeof u === 'object' ? Reflect.get(u, 'id') : u
    const entry: AuditEvent = {
      event,
      at: new Date().toISOString(),
      requestId,
      ip,
      user: typeof id === 'string' || typeof id === 'number' ? id : null,
      details,
      ...(traceId ? { traceId } : {}),
    }
    const sink = app.hooks?.audit
    if (!sink) {
      console.info(JSON.stringify({ audit: entry }))
      return
    }
    try {
      const out = sink(entry)
      if (out instanceof Promise) out.catch((e) => console.error('[fyrqo] audit failed:', e))
    } catch (e) {
      console.error('[fyrqo] audit failed:', e)
    }
  }
  /** Deferred work (`ctx.defer`, `background()`) still running, across requests. */
  let pending = 0
  /** Logs an unexpected error and tells `handleError`, which can't break the answer. */
  const report = (
    error: unknown,
    ctx: HookContext,
    where: 'request' | 'stream' | 'regenerate' | 'error-page' | 'background',
    status: number,
    label: string,
  ): void => {
    console.error(`[fyrqo] ${label} (request ${ctx.requestId}):`, error)
    const hook = app.hooks?.handleError
    if (!hook) return
    const failed = (e: unknown) => console.error('[fyrqo] handleError failed:', e)
    try {
      const out = hook({ error, ctx, status, where })
      if (out instanceof Promise) waitUntil(ctx.platform, out.catch(failed))
    } catch (e) {
      failed(e)
    }
  }
  /** The latest platform `env` (Workers bindings are the same object for every request). */
  let bindings: Record<string, unknown> | undefined
  const { kv, db, files } = createData(app.options?.data, () => bindings)
  const sessions = app.options?.session ? sessionConfig(app.options.session, dev) : undefined
  const builtins = new Map((app.options?.builtins ?? []).map((b) => [b.path, b]))
  /** Origins allowed to post forms here: `trustedOrigins`, plus the CORS origins. */
  const trusted = [
    ...(app.options?.trustedOrigins ?? []),
    ...(cors?.origins.filter((o) => o !== '*') ?? []),
  ]
  const i18n = app.options?.i18n && app.i18n ? { o: app.options.i18n, rt: app.i18n } : null
  const prefs = app.options?.preferences?.declared?.length ? app.options.preferences : null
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
  /** True if this deployment serves `path`. */
  const isServed = (path: string, platform: unknown): boolean => {
    const deployed = listsFor(platform)
    return (!anyLists && deployed === undefined) || servedByAll([built, deployed], path)
  }
  /** Whether a page is served at all: when the lists leave none, every error is JSON. */
  const pagesServed = (platform: unknown): boolean => {
    const deployed = listsFor(platform)
    if (!anyLists && deployed === undefined) return true
    return app.routes.some((r) => r.page !== undefined && servedByAll([built, deployed], r.pattern))
  }

  const fallbacks = (app.fallbacks ?? []).map((f) => ({
    ...f,
    test: createPrefixMatcher(f.pattern),
  }))

  const store =
    app.options?.cache ??
    isrStore(
      app.options?.isr?.store,
      () => bindings,
      app.options?.isr?.maxEntries ?? ISR_MAX_ENTRIES,
    )
  const swr = app.options?.isr?.staleWhileRevalidate ?? ISR_STALE_WHILE_REVALIDATE
  const serveStale = app.options?.isr?.serveStale ?? ISR_SERVE_STALE
  /** Seconds past `revalidate` a copy may still be served: none when stale copies aren't served. */
  const staleFor = serveStale ? swr : 0
  /**
   * Pages regenerating right now: one render per page, however many requests arrive. `revalidatePath` takes a
   * page's render out: it began before the change, so it is not stored, and the next request renders anew.
   */
  const regenerating = new Map<string, Promise<CacheEntry | null>>()
  registerStore(store, regenerating)
  /**
   * The write to the store on its way for a page, with the delete that follows it when an invalidation came
   * meanwhile. The next write of that page waits for it: an earlier render's late answer then cannot delete the
   * newer copy, or land after it, whatever the store does first (make a write visible or acknowledge it).
   */
  const writing = new Map<string, Promise<void>>()

  /** Renders a page to a cache entry, or `null` if it must not be cached. */
  async function regenerate(
    key: string,
    route: RouteDef,
    ctx: RequestContext,
    seconds: number,
  ): Promise<CacheEntry | null> {
    let running = regenerating.get(key)
    if (!running) {
      running = (async () => {
        const headers = new Headers()
        // Complete HTML (no streaming): it's stored and replayed.
        const request = new Request(ctx.request.url, {
          headers: { accept: 'text/html', [PRERENDER_HEADER]: '1' },
        })
        // The copy is for everyone, so nothing of the visitor who caused it gets in: the request has no
        // cookie or other header of theirs, and `locals` is empty (the hooks filled it for that visitor).
        // What remains is what the cache key names: the URL, its params and typed query, and the locale.
        const res = await renderPage(
          route.page as PageModule,
          route.layouts,
          {
            // Not the visitor's nonce either: the copy serves requests with nonces of their own.
            ...withoutNonce(ctx),
            request,
            locals: {},
            setHeader: (k, v) => headers.set(k, v),
            cookies: createCookies(request, headers),
            session: noSession,
          },
          headers,
          route.loading,
        )
        // Only successful, non-personal pages are shared between visitors: no cookie, and no
        // `private` or `no-store` from the page or its loaders.
        if (
          res.status !== 200 ||
          res.headers.has('set-cookie') ||
          notShared(res.headers.get('cache-control'))
        )
          return null
        const entry: CacheEntry = {
          body: await res.text(),
          status: res.status,
          headers: [...res.headers].filter(([k]) => k !== 'cache-control'),
          time: Date.now(),
        }
        // Invalidated while it rendered: its visitors asked before the change and get this copy, the cache
        // does not. Checked in the same step as the write, so no invalidation fits between the two.
        if (regenerating.get(key) !== running) return entry
        const before = writing.get(key)
        const write = (async () => {
          // An earlier render's write, invalidated while the store answered: its delete goes first.
          if (before) {
            await before
            if (regenerating.get(key) !== running) return
          }
          // Kept while it can still be served: fresh, then (with `serveStale`) stale while it regenerates.
          await store.set(key, entry, { ttl: seconds + staleFor })
          // Invalidated while a store that answers later was writing: what it dropped does not come back.
          if (regenerating.get(key) !== running) await store.delete(key)
        })()
        // The next write waits for this one whether it worked or not; this render's own visitor sees its error.
        const done = write.then(
          () => {},
          () => {},
        )
        writing.set(key, done)
        try {
          await write
        } finally {
          if (writing.get(key) === done) writing.delete(key)
        }
        return entry
      })().finally(() => {
        // Not the render a later request started for the same page after an invalidation.
        if (regenerating.get(key) === running) regenerating.delete(key)
      })
      regenerating.set(key, running)
    }
    return running
  }

  /**
   * Serves a `revalidate` page from the cache: HIT while fresh; past `revalidate`, STALE (served at once, refreshed
   * behind) within `staleWhileRevalidate` when `serveStale`, else MISS (rendered fresh for this request, one render
   * however many requests wait). Stores that don't expire keep old copies: their age decides, not the store.
   */
  async function fromCache(
    route: RouteDef,
    ctx: RequestContext,
    seconds: number,
    requestHeaders: Headers,
  ): Promise<Response> {
    // The host is part of the key: a request with a forged `Host` header can't fill the cache
    // with a page whose links point elsewhere and have it served to everyone.
    // Translated: one entry per locale (`query` and `none` routing serve them at one URL).
    const key = cacheKey(ctx.url, i18n ? ctx.locale : undefined, app.options?.isr?.maxHosts)
    const page = route.page as PageModule
    const send = (entry: CacheEntry, state: (typeof ISR_STATES)[number]): Response => {
      const headers = new Headers(entry.headers)
      headers.set(CACHE_STATE_HEADER, state)
      headers.set('age', String(Math.floor((Date.now() - entry.time) / 1000)))
      // CDNs (Vercel, Netlify, Cloudflare...) keep a copy at the edge with the same rules.
      headers.set(
        'cache-control',
        page.cache ??
          (serveStale
            ? `public, max-age=0, s-maxage=${seconds}, stale-while-revalidate=${swr}`
            : `public, max-age=0, s-maxage=${seconds}`),
      )
      return buffered(entry.body, { status: entry.status, headers })
    }
    const entry = await store.get(key)
    const age = entry ? Date.now() - entry.time : Number.POSITIVE_INFINITY
    if (entry && age < seconds * 1000) return send(entry, 'HIT')
    if (entry && age < (seconds + staleFor) * 1000) {
      const task = regenerate(key, route, ctx, seconds).catch((e) =>
        report(e, ctx, 'regenerate', 200, `regenerating ${key} failed`),
      )
      waitUntil(ctx.platform, task)
      return send(entry, 'STALE')
    }
    const fresh = await regenerate(key, route, ctx, seconds)
    if (fresh) return send(fresh, 'MISS')
    // Not cacheable (an error, or a cookie was set): render it normally for this visitor.
    return renderPage(page, route.layouts, ctx, requestHeaders, route.loading)
  }

  /** Runs layout loaders (and the leaf's) in parallel, then renders the document. */
  async function renderTree(
    leaf: { head?: unknown },
    layouts: LayoutModule[],
    ctx: RequestContext,
    headers: Headers,
    status: number,
    loadLeaf: () => unknown,
    view: (data: unknown) => unknown,
  ): Promise<Response> {
    const results = await Promise.all([...layouts.map((l) => l.loader?.(ctx)), loadLeaf()])
    const head: HeadData = {}
    for (const [i, l] of layouts.entries()) resolveHead(l, ctx, results[i], head)
    const leafData = results[results.length - 1]
    resolveHead(leaf, ctx, leafData, head)

    const propsWarn = app.options?.islands?.propsWarn
    const renderCtx: RenderContext = {
      resolveIsland: (id) => app.manifest.islands[id],
      islands: [],
      dev,
      ...(propsWarn !== undefined ? { propsWarn } : {}),
    }
    const prerender = ctx.request.headers.get(PRERENDER_HEADER) === '1'
    let extras: PageExtras | undefined
    // The render's scope: the request's (its URL, stores and session), the state this render hands to the browser,
    // and translation and preferences.
    // The request's map itself, not a copy: a request renders one page at a time (an error page only after the
    // page's render has ended), and each render starts its own state.
    const data = currentScope()?.data ?? new Map<unknown, unknown>([[URL_KEY, ctx.url]])
    data.set(STATE_KEY, new Map())
    renderCtx.scope = { data }
    if (i18n || prefs) {
      extras = { html: '', scripts: '', seo: '' }
      if (i18n) {
        const { o, rt } = i18n
        const locale = ctx.locale
        data.set(I18N_KEY, {
          locale,
          catalog: o.catalogs[locale],
          protocol: ctx.url.protocol,
          links: rt.linkOptions(o),
        })
        renderCtx.resolveCatalog = (id) => app.manifest.i18n?.[id]?.[locale]
        if (head.title !== undefined) head.title = translateHead(o, locale, head.title)
        if (head.description !== undefined)
          head.description = translateHead(o, locale, head.description)
        if (head.meta)
          head.meta = head.meta.map((m) =>
            m.content === undefined ? m : { ...m, content: translateHead(o, locale, m.content) },
          )
        extras.html = ` ${htmlLang(o, locale)}`
        const path = rt.splitPrefix(rt.linkOptions(o) as never, ctx.url.pathname)[1]
        extras.seo = seoTags(
          o,
          rt,
          {
            locale,
            path: o.routing.startsWith('prefix') ? path : ctx.url.pathname,
            search: ctx.url.search,
            origin: prerender ? null : ctx.url.origin,
            protocol: ctx.url.protocol,
          },
          (head.links ?? []).some((l) => l.rel === 'canonical'),
        )
        if (prerender && o.script) extras.scripts += `<script>${o.script}</script>`
      } else extras.html = ` lang="${escapeHtml(app.options?.lang ?? LANG)}"`
      if (prefs) {
        const values = readPreferences(prefs, ctx.request.headers.get('cookie'))
        data.set(PREFS_KEY, values)
        extras.html += preferenceAttrs(prefs, values)
        if (prerender) extras.scripts = `<script>${prefs.script}</script>${extras.scripts}`
      }
    }
    const base = { params: ctx.params, url: ctx.url }
    const outlet = clientNavigation(app.options ?? {}) !== null
    const render = (): unknown => {
      let node: unknown = view(leafData)
      // Client navigation shows `+loading` here while the next page loads.
      if (outlet) node = [new SSRNode('<fyrqo-outlet>'), node, new SSRNode('</fyrqo-outlet>')]
      for (let i = layouts.length - 1; i >= 0; i--) {
        const layout = layouts[i] as LayoutModule
        const children = node as JSX.Element
        node = layout.default({ ...base, data: results[i] as never, children })
      }
      return node
    }
    const timeout = { timeout: app.options?.renderTimeout ?? RENDER_TIMEOUT }
    // Prerendering (static files) waits for everything: the file must be complete HTML.
    if (prerender) {
      const body = await renderToStringAsync(render, renderCtx, timeout)
      const state = renderCtx.scope ? collectState(renderCtx.scope) : null
      return htmlResponse(
        document(app, head, body, renderCtx.islands, state, extras, ctx.url.pathname, ctx.nonce),
        status,
        headers,
      )
    }
    const stream = await renderToStream(render, renderCtx, timeout)
    if (!stream.streaming) {
      const state = renderCtx.scope ? collectState(renderCtx.scope) : null
      return htmlResponse(
        document(
          app,
          head,
          stream.shell,
          renderCtx.islands,
          state,
          extras,
          ctx.url.pathname,
          ctx.nonce,
        ),
        status,
        headers,
      )
    }
    return streamResponse(
      app,
      head,
      stream,
      renderCtx,
      status,
      headers,
      extras,
      ctx.url.pathname,
      ctx.nonce,
      (e) => report(e, ctx, 'stream', status, 'streaming failed'),
    )
  }

  async function renderPage(
    page: PageModule,
    layouts: LayoutModule[],
    ctx: RequestContext,
    headers: Headers,
    loading?: LoadingModule,
  ): Promise<Response> {
    let form: unknown
    const method = ctx.request.method
    if (method !== 'GET' && method !== 'HEAD') {
      if (!page.action)
        return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, HEAD' } })
      if (crossSite(ctx, trusted)) {
        ctx.audit('csrf.refused', { path: ctx.url.pathname })
        return new Response('Cross-site form submission', { status: 403 })
      }
      const result = await page.action(ctx)
      if (result instanceof Response) return withHeaders(result, headers)
      form = result
    }
    const response = await renderTree(
      page,
      layouts,
      ctx,
      headers,
      200,
      () => page.loader?.(ctx),
      (data) => {
        // `search` only for pages with a schema: page islands serialize their props.
        const props = {
          params: ctx.params,
          url: ctx.url,
          data: data as never,
          form,
          ...(page.search !== undefined ? { search: ctx.search } : {}),
        }
        // Client-only page: an island the browser renders, with `+loading` in its place until then.
        if (page.ssr === false)
          return page.default({
            ...props,
            'client:only': loading ? () => loading.default() : true,
          } as never)
        // A page that is an island is the page itself, on screen from the start: it comes to life at load.
        const view = (): unknown => page.default({ ...props, 'client:load': true } as never)
        // With a `+loading` page, a page that waits for data streams: layouts and the
        // loading page first, the page when its data arrives.
        return loading
          ? Suspense({
              // Rendered only if the page actually waits.
              get fallback() {
                return loading.default() as JSX.Element
              },
              get children() {
                return view as JSX.Element
              },
            })
          : view()
      },
    )
    if (!response.headers.has('cache-control')) {
      response.headers.set('cache-control', page.cache ?? CACHE_PAGE)
      // Only the framework's default: a `headers` rule in the config may replace it (`page.cache` too).
      defaulted.set(response, new Set(['cache-control']))
    }
    return response
  }

  /** The error page for a status: the route's nearest one, or the deepest folder's for unmatched URLs. */
  function boundaryFor(status: number, route: RouteDef | null, pathname: string): Boundary | null {
    const pick = (b: { error?: Boundary; notFound?: Boundary }): Boundary | undefined =>
      status === 404 ? (b.notFound ?? b.error) : b.error
    if (route) {
      const b = pick(route)
      if (b) return b
    } else {
      for (const f of fallbacks) {
        if (!f.test(pathname)) continue
        const b = pick(f)
        if (b) return b
      }
    }
    if (status === 404 && app.notFound) return { page: app.notFound as never, layouts: [] }
    return null
  }

  /** Renders the nearest error page inside its layouts; falls back to no layouts, then to plain HTML. */
  async function renderError(
    status: number,
    message: string,
    ctx: RequestContext,
    headers: Headers,
    route: RouteDef | null,
    stack?: string,
  ): Promise<Response> {
    headers.set('cache-control', 'no-store')
    const boundary = boundaryFor(status, route, ctx.url.pathname)
    if (!boundary) return plainError(status, message, headers)
    const props: ErrorProps = {
      status,
      message,
      params: ctx.params,
      url: ctx.url,
      requestId: ctx.requestId,
    }
    if (stack) props.stack = stack
    const view = (): unknown => boundary.page.default({ ...props, 'client:load': true } as never)
    for (const layouts of [boundary.layouts, []]) {
      try {
        return await renderTree(boundary.page, layouts, ctx, headers, status, () => props, view)
      } catch (e) {
        report(e, ctx, 'error-page', status, 'error page failed to render')
        if (layouts.length === 0) break
      }
    }
    return plainError(status, message, headers)
  }

  /** Turns anything thrown while handling a request into a response. */
  async function fromThrown(
    thrown: unknown,
    ctx: RequestContext,
    headers: Headers,
    route: RouteDef | null,
  ): Promise<Response> {
    if (thrown instanceof Response) return withHeaders(thrown, headers)
    const e =
      thrown instanceof RenderTimeoutError
        ? new HttpError(504, 'The page took too long to load')
        : thrown
    const known = e instanceof HttpError
    const status = known ? e.status : 500
    if (!known) report(e, ctx, 'request', 500, route ? `route ${route.id}` : ctx.url.pathname)
    const message = known
      ? e.message
      : dev && e instanceof Error
        ? e.message
        : 'Something went wrong'
    if (!wantsHtml(ctx.request) || !pagesServed(ctx.platform))
      return withHeaders(json({ status, message }, { status }), headers)
    const stack = !known && dev && e instanceof Error ? e.stack : undefined
    return renderError(status, message, ctx, headers, route, stack)
  }

  async function handle(
    request: Request,
    platform: unknown,
    nonce: string | undefined,
  ): Promise<Response> {
    bindings = platformEnv(platform) ?? bindings
    const url = new URL(request.url)
    if (url.pathname.length > 1 && url.pathname.endsWith('/')) {
      // A path, never a URL: no host can get in, and `//evil.example/a/` must not become a
      // protocol-relative `Location`, so leading slashes collapse to one.
      const path = `/${url.pathname.replace(/^[/\\]+/, '').replace(/\/+$/, '')}`
      return redirect(path + url.search, 308)
    }
    const headers = new Headers()
    // The locale, before hooks (they see `ctx.locale`); routes match the path without its prefix.
    const loc = i18n
      ? i18n.rt.resolveLocale(i18n.o, {
          url: request.url,
          cookie: request.headers.get('cookie'),
          acceptLanguage: request.headers.get('accept-language'),
          userAgent: request.headers.get('user-agent'),
        })
      : undefined
    // The jar is made when `ctx.cookies` is read; the session needs only its own cookie, found without it.
    let jar: Cookies | undefined
    const cookieHeader = sessions ? request.headers.get('cookie') : null
    // Drawn when read (a log, an audit event, an error page): most requests are none of those.
    let requestId: string | undefined
    const idOf = (): string => {
      requestId ??= requestIdOf(request, platform)
      return requestId
    }
    const locals: Record<string, unknown> = {}
    const audit = (event: string, details: Record<string, unknown> = {}): void =>
      writeAudit(
        event,
        details,
        idOf(),
        clientAddress(request, platform) ?? null,
        locals,
        traceIdOf(platform),
      )
    // Read before hooks, so they and every loader see it; written to the response once it is ready.
    const waitFor: Promise<unknown>[] = []
    const defer = (task: PromiseLike<unknown> | (() => unknown)): void => {
      const run = Promise.resolve()
        .then(typeof task === 'function' ? task : () => task)
        .catch((e) => report(e, base, 'background', 200, 'deferred work failed'))
        .finally(() => {
          pending--
        })
      if (++pending > BACKGROUND_MAX_TASKS) waitFor.push(run)
      waitUntil(platform, run)
    }
    const reading = sessions
      ? requestSession(
          (name) => cookieNamed(cookieHeader, name),
          sessions,
          platform,
          dev,
          audit,
          kv,
        )
      : undefined
    const loaded = reading instanceof Promise ? await reading : reading
    const base: HookContext = {
      request,
      url,
      // Whatever the host passed (or nothing); its shape is the generated `Platform`.
      platform: platform as Platform,
      locals,
      audit,
      defer,
      setHeader: (name, value) => headers.set(name, value),
      kv,
      db,
      files,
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
    }
    // Set, not spread in: no object made per request for a CSP that is off.
    if (nonce) base.nonce = nonce
    const hook = app.hooks?.handle
    // Plain functions, not async ones, where they only hand a promise on: each async layer is a frame and more
    // microtask turns on every request.
    const run = loc
      ? async (ctx: HookContext): Promise<Response> =>
          localized(await dispatch(ctx, headers, loc), ctx, loc)
      : (ctx: HookContext): Promise<Response> => dispatch(ctx, headers, loc)
    const answer = hook
      ? async (): Promise<Response> => {
          try {
            return await hook({ ctx: base, resolve: run })
          } catch (e) {
            return fromThrown(e, { ...base, params: {}, search: {} }, headers, null)
          }
        }
      : (): Promise<Response> => run(base)
    return inRequest(url, loaded, waitFor, answer)
  }

  /**
   * Runs a request's answer in its scope: one instance of each store for its hooks, guards, loaders, actions,
   * endpoints and renders (made here, so a render's copy of the scope shares it), the session's part only when there
   * is one. Waits for the deferred work past `BACKGROUND_MAX_TASKS`, then writes the session.
   */
  async function inRequest(
    url: URL,
    loaded: LoadedSession | undefined,
    waitFor: readonly Promise<unknown>[],
    answer: () => Promise<Response>,
  ): Promise<Response> {
    const data = new Map<unknown, unknown>()
    data.set(URL_KEY, url)
    data.set(STORES_KEY, new Map())
    const ends = loaded ? new Set<() => void>() : undefined
    if (loaded) {
      // The loaded session, not the session: a `session` store reads it, so that a request without one makes none.
      data.set(SESSION_KEY, loaded)
      data.set(END_KEY, ends)
    }
    const response = await runInRequest({ data }, answer)
    if (waitFor.length > 0) await Promise.allSettled(waitFor)
    if (!loaded || !ends) return response
    // Before the session is written: `session`-scoped stores save into it.
    for (const end of ends) end()
    const committing = loaded.commit()
    const cookie = committing instanceof Promise ? await committing : committing
    return cookie ? withCookie(response, cookie) : response
  }

  /** Redirects to the page in this locale, and `Vary` for pages whose locale was detected. */
  function localized(response: Response, ctx: HookContext, loc: Resolution): Response {
    const { o, rt } = i18n as NonNullable<typeof i18n>
    const location = response.headers.get('location')
    const vary = loc.vary && (response.headers.get('content-type') ?? '').startsWith('text/html')
    if (!(location?.startsWith('/') && response.status >= 300 && response.status < 400) && !vary)
      return response
    const out = isUpgrade(response) ? response : new Response(response.body, response)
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
    const body = bodies.get(response)
    if (body !== undefined) bodies.set(out, body)
    return out
  }

  async function dispatch(
    base: HookContext,
    headers: Headers,
    loc?: Resolution,
  ): Promise<Response> {
    const { request, url } = base
    // Realtime channels: after hooks (auth, `ctx.locals`), before routes.
    if (app.channels && url.pathname.startsWith(CHANNEL_PREFIX)) {
      const raw = url.pathname.slice(CHANNEL_PREFIX.length)
      // A malformed escape names no channel (as in Rust); the route match below answers 400.
      const name = decodedOr(raw)
      const mod = Object.hasOwn(app.channels, name) ? app.channels[name] : undefined
      if (mod) {
        // Browsers send cookies with cross-site WebSockets and EventSources: refuse those.
        if (crossSite({ ...base, params: {}, search: {} }, trusted))
          return new Response('Cross-site channel connection', { status: 403 })
        // Cloudflare Workers with the channels Durable Object: the room's object serves it.
        const ns = channelsNamespace(platformEnv(base.platform), CLOUDFLARE_CHANNELS_BINDING)
        if (ns) return forwardChannel(ns, name, request, url, base.locals)
        const upgrade = (base.platform as { upgradeWebSocket?: UpgradeWebSocket } | undefined)
          ?.upgradeWebSocket
        return serveChannel({
          name,
          mod,
          request,
          url,
          locals: base.locals,
          platform: base.platform,
          upgrade,
          ...(app.options?.realtime ? { options: app.options.realtime } : {}),
          defaults: {
            heartbeat: REALTIME_HEARTBEAT,
            maxMessageBytes: REALTIME_MAX_MESSAGE_BYTES,
            transports: REALTIME_TRANSPORTS,
          },
        })
      }
    }
    const builtin = builtins.get(url.pathname)
    if (builtin && (request.method === 'GET' || request.method === 'HEAD')) {
      headers.set('content-type', builtin.type)
      headers.set('cache-control', CACHE_BUILTIN)
      return new Response(request.method === 'HEAD' ? null : builtin.body, { headers })
    }
    let found: ReturnType<typeof match>
    try {
      found = match(loc ? loc.path : url.pathname)
    } catch (e) {
      // `/blog/%E0`: a malformed escape in a param is the client's error (400), as in Rust.
      if (!(e instanceof URIError)) throw e
      return fromThrown(
        error(400, 'Malformed URL'),
        { ...base, params: {}, search: {} },
        headers,
        null,
      )
    }
    // `/es-xx/…`, a locale the app doesn't have: not the source's page under another URL.
    const unknownLocale =
      loc?.notFound && found?.route.pattern.split('/')[1] !== url.pathname.split('/')[1]
    if (!found || unknownLocale || !isServed(loc ? loc.path : url.pathname, base.platform)) {
      const ctx: RequestContext = { ...base, params: {}, search: {} }
      return fromThrown(notFound(), ctx, headers, null)
    }
    // The request's context itself, not a copy: a spread would read every getter on it, and the request id is one
    // so that a request nobody logs or reports draws none.
    const ctx: RequestContext = Object.assign(base, { params: found.params as Params, search: {} })
    const { route } = found
    let leafAfter: readonly After[] | undefined
    const routed = async (): Promise<Response> => {
      try {
        // The route's `search` schema (the page's, else the endpoint's), as on the Rust runtime.
        const schema = route.page?.search ?? route.endpoint?.search
        if (schema !== undefined) {
          if (!app.parseSearch)
            throw new Error(`route ${route.id} exports \`search\`, but no parser was passed`)
          const strict = (app.options?.invalidSearch ?? INVALID_SEARCH) === '400'
          const parsed = await app.parseSearch(schema, url.searchParams, strict)
          if ('response' in parsed) return withHeaders(parsed.response, headers)
          ctx.search = parsed.value
        }
        const read = request.method === 'GET' || request.method === 'HEAD'
        const wantsPage = route.page && read && wantsHtml(request)
        // A page and an endpoint at one URL: `Accept` picks the answer, so caches must key on it.
        const negotiated = read && route.page !== undefined && route.endpoint !== undefined
        const answer = (response: Response): Response =>
          negotiated ? varyOn(response, 'Accept') : response
        // A page at a URL without its locale: to the reader's locale's URL.
        if (wantsPage && loc?.redirect) {
          const to = new Response(null, {
            status: loc.status ?? 302,
            headers: { location: loc.redirect, 'cache-control': 'no-store' },
          })
          if (loc.vary) for (const v of loc.vary) to.headers.append('vary', v)
          return answer(to)
        }
        const leaf = route.endpoint && !wantsPage ? route.endpoint : route.page
        // Rate limits first: a refused request runs nothing of the app.
        const limits =
          app.options?.rateLimit || leaf?.rateLimit
            ? matchingRules(app.options?.rateLimit, url.pathname)
            : undefined
        if (limits && leaf?.rateLimit) limits.push([route.id, leaf.rateLimit])
        if (limits && limits.length > 0) {
          const limited = await checkRateLimits(
            limits,
            ctx.kv,
            (key) =>
              (key === 'session' ? sessionId(ctx) : undefined) ??
              clientAddress(request, ctx.platform),
            Date.now(),
          )
          if (limited.retryAfter !== undefined) {
            ctx.audit('rate.limited', { route: route.id })
            return answer(tooManyRequests(limited))
          }
          for (const [k, v] of limited.headers) headers.append(k, v)
        }
        const guarding = guard(route, ctx, leaf)
        const guarded = guarding && (await guarding)
        if (guarded) return answer(withHeaders(guarded, headers))
        leafAfter = leaf?.after
        const before = hooksOf(app.hooks?.before, route.layouts, layoutBefore, leaf?.before)
        const early = before.length > 0 ? await runBefore(before, ctx) : undefined
        if (early) return answer(withHeaders(early, headers))
        /** `export const idempotent`: a repeated `Idempotency-Key` gets the first answer. */
        const once = (run: () => Promise<Response>): Promise<Response> =>
          leaf?.idempotent
            ? idempotently(
                request,
                ctx.kv,
                `${route.id}:${sessionId(ctx) ?? clientAddress(request, ctx.platform) ?? ''}`,
                leaf.idempotent,
                run,
              )
            : run()
        if (route.endpoint && !wantsPage) {
          // Forms can be posted from any site with the visitor's cookies (CSRF); JSON can't
          // without CORS. Refuse cross-site form submissions to endpoints too.
          if (isForm(request) && crossSite(ctx, trusted)) {
            ctx.audit('csrf.refused', { path: ctx.url.pathname })
            return new Response('Cross-site form submission', { status: 403 })
          }
          // Headers the hooks set (a rotated session cookie…) go on the endpoint's answer too.
          const endpoint = route.endpoint
          return answer(withHeaders(await once(() => callEndpoint(endpoint, ctx)), headers))
        }
        const revalidate = route.page?.revalidate
        if (
          route.page &&
          revalidate !== undefined &&
          !dev &&
          (request.method === 'GET' || request.method === 'HEAD') &&
          request.headers.get(PRERENDER_HEADER) !== '1' &&
          !notShared(route.page.cache) &&
          // Decided before the lookup: hooks that marked this request's answer personal (a cookie, `private`,
          // `no-store`) get a render of its own, whatever copy the cache holds.
          !headers.has('set-cookie') &&
          !notShared(headers.get('cache-control'))
        )
          return answer(await fromCache(route, ctx, revalidate, headers))
        const page = route.page
        if (page)
          return answer(
            await once(() => renderPage(page, route.layouts, ctx, headers, route.loading)),
          )
        return new Response('Method Not Allowed', { status: 405 })
      } catch (e) {
        return fromThrown(e, ctx, headers, route)
      }
    }
    const response = await routed()
    const after = hooksOf(app.hooks?.after, route.layouts, layoutAfter, leafAfter)
    if (after.length === 0) return response
    try {
      return await runAfter(after, ctx, response)
    } catch (e) {
      return fromThrown(e, ctx, headers, route)
    }
  }

  let initialized: Promise<void> | undefined
  const init = (env?: Record<string, unknown>): Promise<void> => {
    const hook = app.hooks?.init
    initialized ??= hook
      ? Promise.resolve().then(async () => void (await hook({ env: env ?? {} })))
      : Promise.resolve()
    return initialized
  }
  const respond: Handler = async (request, platform) => {
    // On hosts that never call `init` first (Workers, functions), the first request runs it.
    if (app.hooks?.init) await init(envOf(platform))
    try {
      if (cors && isPreflight(request)) return preflight(request, cors)
      const nonce = nonces ? newNonce() : undefined
      let response = finish(
        request,
        await handle(request, platform, nonce),
        app.options?.etag ?? ETAG,
      )
      if (headerRules.length > 0) response = withHeaderRules(request, response, headerRules, nonce)
      return cors ? withCors(request, response, cors) : response
    } catch (e) {
      if (e instanceof Response) return e
      console.error('[fyrqo]', e)
      // Still with the security headers: an error page is a page.
      const failed = plainError(500, dev && e instanceof Error ? e.message : 'Something went wrong')
      return headerRules.length > 0 ? withHeaderRules(request, failed, headerRules) : failed
    }
  }
  respond.served = isServed
  if (app.hooks?.init) respond.init = init
  return respond
}

/** The host's `env` bindings on a platform object, if it has them. */
function envOf(platform: unknown): Record<string, unknown> {
  return { ...platformEnv(platform) }
}

/** `decodeURIComponent(s)`, or `s` itself when its escapes are malformed. */
function decodedOr(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/**
 * The route's guards, outermost layout first, then the page's or endpoint's own: the first that refuses answers.
 * A returned `Response` is the answer; `false` is a 403 (thrown, so the error page renders).
 */
const NO_HOOKS: readonly never[] = []
const layoutBefore = (l: LayoutModule): readonly Before[] | undefined => l.before
const layoutAfter = (l: LayoutModule): readonly After[] | undefined => l.after

/** The app's hooks, its layouts' (outermost first), then the route's; nothing made per request when there are none. */
function hooksOf<T>(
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

/** Runs the route's guards, layouts' first; `undefined` (not a promise) when it has none, the common case. */
function guard(
  route: RouteDef,
  ctx: RequestContext,
  leaf: { guard?: Guard } | undefined,
): Promise<Response | undefined> | undefined {
  const guards: Guard[] = []
  for (const l of route.layouts) if (l.guard) guards.push(l.guard)
  if (leaf?.guard) guards.push(leaf.guard)
  return guards.length > 0 ? runGuards(route, ctx, guards) : undefined
}

async function runGuards(
  route: RouteDef,
  ctx: RequestContext,
  guards: Guard[],
): Promise<Response | undefined> {
  for (const g of guards) {
    const result = await g(ctx)
    if (result instanceof Response || result === false)
      ctx.audit('guard.denied', { route: route.id, status: result === false ? 403 : result.status })
    if (result instanceof Response) return result
    if (result === false) throw new HttpError(403, 'Forbidden')
  }
  return undefined
}

async function callEndpoint(mod: EndpointModule, ctx: RequestContext): Promise<Response> {
  const method = ctx.request.method as (typeof ENDPOINT_METHODS)[number] | 'HEAD'
  const fn = method === 'HEAD' ? mod.GET : mod[method]
  if (fn) return fn(ctx)
  const allow = ENDPOINT_METHODS.filter((m) => mod[m]).join(', ')
  return new Response('Method Not Allowed', { status: 405, headers: { allow } })
}
