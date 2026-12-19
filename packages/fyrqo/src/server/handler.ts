import { parseTraceparent, readEnv } from '#config'
import {
  BACKGROUND_MAX_TASKS,
  CACHE_BUILTIN,
  CACHE_MAX_ENTRIES,
  CACHE_PAGE,
  CHANNEL_PREFIX,
  CSRF,
  ENV_ROUTES_EXCLUDE,
  ENV_ROUTES_INCLUDE,
  ETAG,
  INVALID_SEARCH,
  ISLAND_PRELOAD,
  LANG,
  PRERENDER_HEADER,
  REALTIME_HEARTBEAT,
  REALTIME_MAX_MESSAGE_BYTES,
  REALTIME_TRANSPORTS,
  REDIRECT_STATUS,
  RENDER_TIMEOUT,
  REQUEST_ID_HEADER,
  REVALIDATE_STALE,
  SPECULATION_EAGERNESS,
  TRAILING_SLASH,
  VIEWPORT,
} from '#config/defaults'
import { CLOUDFLARE_CHANNELS_BINDING } from '#config/defaults-hosts'
import {
  applyHeaderRules,
  type HeaderRule,
  inlineScripts,
  policyKey,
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
import {
  canonicalPath,
  deployLists,
  type RouteLists,
  routeKept,
  servedByAll,
  trailingSlash,
} from '#config/paths'
import { serialize } from '#config/serial'
import { scriptJson } from '#config/text'
import { currentScope, type JSX, Suspense } from '#core'
import { createData, createPubSub, type Drivers, deferredKv } from '#data'
import type { JobContext, JobInfo, JobsConfig, JobsHost } from '#jobs'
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
  HookRequestContext,
  LayoutModule,
  LoadingModule,
  Locale,
  PageModule,
  Params,
  PluginContext,
  RequestContext,
  RouteDef,
  RouteInfo,
} from '#router'
import {
  contextStores,
  createMatcher,
  createPrefixMatcher,
  hostPlatform,
  requestLocals,
  revalidateRule,
  runAfter,
  runBefore,
  withPluginValues,
} from '#router'
import { answerFor, bindCodecs, bodies, buffered, type Codec, codecsOf } from '#router/codecs'
import type * as Spec from '#spec'
import type { ClientManifest, ClientNavigation, RouteCss } from '#spec'
import { installStoreSync } from '#store/sync'
import { type BuiltinCode, missingBuiltin } from './builtins.ts'
import {
  type CacheEntry,
  type CacheStore,
  cacheStore,
  isCacheStore,
  notShared,
  waitUntil,
} from './cache.ts'
import { type CdnPurge, cdnCode, purgeOwn, withCdnTags } from './cdn.ts'
import { checkCodecs, requestCodecs, responseType } from './codecs.ts'
import { lifecycleOf, type Operation, operationOf, unauthorized, versionPath } from './contract.ts'
import { cookieNamed, createCookies } from './cookies.ts'
import { corsCode } from './cors.ts'
import { clientGone, goneResponse } from './disconnect.ts'
import { etagCode } from './etag.ts'
import {
  htmlLang,
  type I18nRuntime,
  preferenceAttrs,
  readPreferences,
  seoTags,
  translateHead,
} from './i18n.ts'
import { idempotencyCode } from './idempotency.ts'
import { ANY_ROUTE, type ReportTarget, type SecurityReporter } from './inventory.ts'
import { type AppJobs, appJobs, envReader, noJobs } from './jobs.ts'
import { observe, observed, timed, withObserved } from './observe.ts'
import { configureFetch } from './outbound.ts'
import { field, platformEnv, platformTls } from './platform.ts'
import type { PluginHost, RunningApp, serverLifecycle } from './plugins.ts'
import { rateLimitCode } from './rate-limit.ts'
import { type CachedRoute, responseCache } from './response-cache.ts'
import { limitBody, routeHeaderRules, rulesOf, targetOf, within } from './rules.ts'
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
import { securityCode } from './security.ts'
import { type LoadedSession, noSession, type SessionSettings, sessionsCode } from './session.ts'
import { isUpgrade } from './upgrade.ts'

// The shapes the build writes and both runtimes read come from `@fyrqo/spec` (generated with
// the Rust types). Only what can't be JSON (an app's own cache store) is added here.
export type { Builtin, ClientManifest, ClientNavigation } from '#spec'

export interface AppOptions extends Omit<Spec.AppOptions, 'cache' | 'jobs' | 'session'> {
  /**
   * The response cache of routes with `revalidate`: `store` is a driver (`memory`, `cloudflare-kv`) or, on the TS
   * runtime, the app's own `CacheStore`; `maxEntries`, `maxHosts`.
   */
  cache?: Omit<Spec.CacheOptions, 'store'> & { store?: Spec.CacheStoreOptions | CacheStore }
  /** Background jobs (`src/jobs`): the driver by name or, on the TS runtime, the app's own `JobQueue`. */
  jobs?: JobsConfig
  /** `ctx.session`: `store` is `cookie`, `kv` or, on the TS runtime, the app's own `SessionStore`. */
  session?: SessionSettings
}

/**
 * Checks an endpoint's answer against the schema its `route()` declares for the status (`checkResponse` from
 * `@fyrqo/openapi`). The generated server entry passes it in `fyrqo dev`, tests and with `api.validateResponses`.
 */
export type ResponseChecker = (
  handler: unknown,
  operation: string,
  response: Response,
) => Response | Promise<Response>

/** What `handle` in `src/hooks.ts` receives: the request, before routing. */
// The context of `handle`, which runs before routing and the plugins: none of their values yet.
export type HookContext = Omit<PluginContext, 'params' | 'search' | 'route'>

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
export type HandleError = (
  input:
    | {
        error: unknown
        ctx: HookContext
        /** The status the visitor gets (500 for most; 200 when a streamed region or a regeneration failed). */
        status: number
        /** Where it happened. */
        where: 'request' | 'stream' | 'regenerate' | 'error-page' | 'background'
      }
    | {
        error: unknown
        /** The job's context (`src/jobs`): its last attempt failed, and it is a dead letter now. */
        ctx: JobContext
        status: 500
        where: 'job'
        job: JobInfo
      },
) => unknown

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
  /** Where `security.report` sends change reports (pages whose scripts or security headers left the inventory). */
  securityReport?: SecurityReporter
  init?: Init
  /**
   * Runs before the server accepts connections, after the plugins' own (RFC 0031 §5); a throw stops the start. On
   * hosts without a start (Workers, functions), before the first request is answered.
   */
  onStart?: (app: RunningApp) => unknown
  /** Runs after the server stops accepting, before the plugins' own, within `server.shutdown.timeout`. */
  onStop?: (app: RunningApp) => unknown
  /** The app's own data drivers, in place of the `data` options of the same name (RFC 0023). */
  drivers?: Drivers
  /** The app's own CDN purge by tag, for any CDN: in place of `app.cdn` (RFC 0019 §7). TypeScript runtime only. */
  cdn?: CdnPurge
  /**
   * More body types than JSON, forms, text and bytes (RFC 0031 §6): a request body is read by its `Content-Type`,
   * and the data an endpoint returns (rather than a `Response`) is written by `Accept`.
   */
  codecs?: readonly Codec[]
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
  /** Checks endpoint answers against their declared schemas (`api.validateResponses`). */
  checkResponse?: ResponseChecker
  /** Locale resolution and links (`@fyrqo/i18n/resolve`), when the app has `i18n`. */
  i18n?: I18nRuntime
  /** Copies the build rendered of routes with `prerender` and `revalidate`, by path: the cache starts with them. */
  seed?: Record<string, CacheEntry>
  /** `src/jobs/<name>.ts` modules and the code that runs them (RFC 0023). */
  jobs?: AppJobs
  /**
   * `plugins` of the config (RFC 0031), around `src/hooks.ts`, the layouts and the routes, in order:
   * `pluginHost(plugins, routes)`, whose `routes` the caller adds to `routes`. Made by the caller, so an app without
   * plugins bundles none of their code.
   */
  plugins?: PluginHost | undefined
  /**
   * `serverLifecycle`, for an app with `onStart` or `onStop` (in its plugins or `src/hooks.ts`): the handler then
   * has `start` and `stop`. Passed in, so an app without them bundles none of it.
   */
  lifecycle?: typeof serverLifecycle | undefined
  /**
   * The built-in plugins' code (RFC 0031 §1) for `createAppHandler`: each part only when the app uses it, so an app
   * without them bundles none of it. `createHandler` passes every part.
   */
  builtins?: BuiltinCode | undefined
}

export type Handler = ((request: Request, platform?: unknown) => Promise<Response>) & {
  /** Runs `init` from `src/hooks.ts` once (later calls get the same promise); servers call it at start. */
  init?(env?: Record<string, unknown>): Promise<void>
  /**
   * Runs `onStart` of the plugins, then of `src/hooks.ts` (once; later calls get the same promise). Servers call it
   * before they accept connections; it rejects when one throws. Set only when something has `onStart` or `onStop`.
   */
  start?(env?: Record<string, unknown>): Promise<void>
  /** Runs `onStop` of `src/hooks.ts`, then of the plugins, last first. Servers call it once they stop accepting. */
  stop?(): Promise<void>
  /** Whether this deployment serves `path` (its route lists); servers ask it before a prerendered page. */
  served(path: string, platform?: unknown): boolean
  /** The app's jobs (`src/jobs`): servers start their runner, Workers hand them queue batches and cron ticks. */
  jobs?: JobsHost
}

/** The response cache's store from `app.cache`; a `CacheStore` given as `app.cache` itself is refused. */
function storeOf(cache: AppOptions['cache'], bindings: () => Record<string, unknown> | undefined) {
  if (isCacheStore(cache))
    throw new Error(
      '`app.cache` is `{ store, maxEntries, maxHosts }` now: pass your CacheStore as `cache.store`.',
    )
  return cacheStore(cache?.store, bindings, cache?.maxEntries ?? CACHE_MAX_ENTRIES)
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

function tag(name: string, attrs: Record<string, string>): string {
  let html = `<${name}`
  for (const [key, value] of Object.entries(attrs)) html += ` ${key}="${escapeHtml(value)}"`
  return html + '>'
}

function resourceLink(
  rel: 'stylesheet' | 'modulepreload',
  href: string,
  sri: ClientManifest['integrity'],
): string {
  const integrity = sri?.[href]
  return tag('link', integrity ? { rel, href, integrity } : { rel, href })
}

function sheetLink(sheet: RouteCss['css'], sri: ClientManifest['integrity']): string {
  return 'inline' in sheet
    ? `<style>${sheet.inline.replace(/<\/style/gi, '<\\/style')}</style>`
    : resourceLink('stylesheet', sheet.href, sri)
}

function fontLinks(fonts: readonly string[]): string {
  let html = ''
  for (const href of fonts)
    html += tag('link', { rel: 'preload', href, as: 'font', type: 'font/woff2', crossorigin: '' })
  return html
}

const stateScript = (state: Record<string, unknown>, first: boolean): string =>
  `<script type="application/json" ${first ? 'id="fyrqo-state"' : 'data-fyrqo-state'}>${scriptJson(serialize(state))}</script>`

const loaderBody = (manifest: ClientManifest): string =>
  manifest.loader.replace(/<\/script/gi, '<\\/script')

function loaderScript(app: App, streaming: boolean): string {
  // The state and island HTML are already parsed. An earlier router module can still be downloading.
  const early = streaming || (app.manifest.router && clientNavigation(app.options ?? {}))
  return `<script type="module"${early ? ' async' : ''}>${loaderBody(app.manifest)}</script>`
}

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

/** An inline script Fyrqo writes, and why (`security/scripts.json`). */
export interface InlineScript {
  reason: Spec.ScriptReason
  text: string
}

/**
 * Every inline script a page of this build can have, with why it is there: what a Content Security Policy lists the
 * hashes of, and the build's script inventory. The same for every page and request.
 */
export function inlineScriptsOf(
  manifest: ClientManifest,
  options: AppOptions = {},
): InlineScript[] {
  const out: InlineScript[] = [
    { reason: 'streaming', text: SWAP_SCRIPT.slice('<script>'.length, -'</script>'.length) },
  ]
  if (manifest.loader) out.push({ reason: 'loader', text: loaderBody(manifest) })
  if (manifest.importMap) out.push({ reason: 'import-map', text: manifest.importMap })
  const rules = speculationRules(options)
  if (rules) out.push({ reason: 'speculation-rules', text: rules })
  if (options.head)
    for (const text of inlineScripts(options.head)) out.push({ reason: 'head', text })
  // Prerendered pages: preferences and the locale set before the first paint.
  if (options.preferences?.declared?.length)
    out.push({ reason: 'preference', text: options.preferences.script })
  if (options.i18n?.script) out.push({ reason: 'locale', text: options.i18n.script })
  for (const text of manifest.beforePaint ?? []) out.push({ reason: 'before-paint', text })
  return out
}

/**
 * The bodies of every inline script a page of this build can have: what a Content Security Policy lists the hashes
 * of. The same for every page and request, so the policy is one string, computed at build time.
 */
export function inlineScriptBodies(manifest: ClientManifest, options: AppOptions = {}): string[] {
  return inlineScriptsOf(manifest, options).map((s) => s.text)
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
  own: RouteCss | undefined,
): string {
  const tail =
    islands.length > 0
      ? (state ? stateScript(state, true) : '') + withNonce(loaderScript(app, false), nonce)
      : ''
  return `${documentStart(app, head, islands, false, extras, path, nonce, own)}${body}${tail}</body></html>`
}

/** The build marker for the page at `path`: the build, then its policy rules (`#1,3`) if any. */
function withPolicy(build: string, rules: readonly HeaderRule[] | undefined, path: string): string {
  const key = rules ? policyKey(rules, path) : ''
  return key ? `${build}#${key}` : build
}

/**
 * Everything up to and including `<body>`. `streaming`: regions will follow the shell. `own`: the route's own
 * stylesheet (`css.split`), after the shared one.
 */
function documentStart(
  app: App,
  head: HeadData,
  islands: IslandUse[],
  streaming: boolean,
  extras: PageExtras | undefined,
  path: string,
  nonce: string | undefined,
  own: RouteCss | undefined,
): string {
  const o = app.options ?? {}
  const nav = clientNavigation(o)
  const viewport = o.viewport ?? VIEWPORT
  let h = '<meta charset="utf-8">'
  if (viewport !== false) h += tag('meta', { name: 'viewport', content: viewport })
  // `security.sri`: the import map goes before any module loads, so `import()` of an island is checked too.
  const sri = app.manifest.integrity
  const modules = islands.length > 0 || (nav !== null && app.manifest.router !== undefined)
  if (app.manifest.importMap && modules)
    h += withNonce(`<script type="importmap">${app.manifest.importMap}</script>`, nonce)
  if (extras) h += withNonce(extras.scripts, nonce)
  // `app.beforePaint`, after Fyrqo's own (a module can read the attributes they set), before any stylesheet.
  // The nonce on the tag only: the script's own text is the module's.
  if (app.manifest.beforePaint)
    for (const script of app.manifest.beforePaint)
      h += `<script${nonce ? ` nonce="${nonce}"` : ''}>${script}</script>`
  h += `<title>${escapeHtml(head.title ?? '')}</title>`
  if (head.description) h += tag('meta', { name: 'description', content: head.description })
  if (head.meta) for (const m of head.meta) h += tag('meta', m)
  if (head.links) for (const l of head.links) h += tag('link', l)
  if (extras) h += extras.seo
  const css = app.manifest.css
  const style = layoutStyle(app.manifest, o, nav !== null, islands.length > 0, streaming)
  if (style) h += `<style>${style}</style>`
  if (app.manifest.fonts) h += fontLinks(app.manifest.fonts)
  if (own?.fonts) h += fontLinks(own.fonts)
  if (css && 'href' in css) h += resourceLink('stylesheet', css.href, sri)
  // Layouts in scanner order, then the page. Old manifests have only the last sheet.
  if (own?.layouts) for (const sheet of own.layouts) h += sheetLink(sheet, sri)
  if (own) h += sheetLink(own.css, sri)
  let preload: Set<string> | undefined
  for (const i of islands) {
    if (i.strategy !== 'load' || !(o.islands?.preload ?? ISLAND_PRELOAD)) continue
    preload ??= new Set()
    preload.add(i.url)
    // The island's catalog chunk loads with it (`fyrqo/i18n`).
    if (i.catalog) preload.add(i.catalog)
  }
  if (preload) for (const href of preload) h += resourceLink('modulepreload', href, sri)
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
    const integrity = sri?.[app.manifest.router]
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

// The renderer and CSP generator must agree byte for byte, including the HTML end-tag escape.
function layoutStyle(
  manifest: ClientManifest,
  o: AppOptions,
  nav: boolean,
  islands: boolean,
  streaming: boolean,
): string {
  const css = manifest.css
  let style = o.viewTransitions === false ? '' : '@view-transition{navigation:auto}'
  if (islands || nav || streaming) style += 'fyrqo-island{display:contents}'
  if (nav) style += 'fyrqo-outlet{display:contents}'
  if (streaming) style += 'fyrqo-suspense{display:contents}'
  if (css && 'inline' in css) style += css.inline
  return style.replace(/<\/style/gi, '<\\/style')
}

/** All possible layout sheets for this build, independent of route count and request data. */
export function inlineStyleBodies(
  manifest: ClientManifest,
  options: AppOptions,
  streaming: boolean,
): string[] {
  const nav = clientNavigation(options) !== null
  const sheet = (islands: boolean, stream: boolean) =>
    layoutStyle(manifest, options, nav, islands, stream)
  const bodies = new Set([sheet(false, false), sheet(true, false)])
  if (streaming) bodies.add(sheet(true, true))
  bodies.delete('')
  return [...bodies]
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

export { etag } from './etag.ts'

/** Headers the framework set as defaults on a response, which `headers` rules may replace. */
const defaulted = new WeakMap<Response, Set<string>>()

/** The config's `headers` and `security` rules (see @fyrqo/config/headers), on a response. */
function withHeaderRules(
  request: Request,
  response: Response,
  rules: readonly Spec.HeaderRule[],
  nonce?: { value: string; apply: (headers: Headers, nonce: string) => void },
): Response {
  const path = new URL(request.url).pathname
  const own = defaulted.get(response)
  const apply = (headers: Headers): void => {
    applyHeaderRules(headers, path, rules, own)
    if (nonce) nonce.apply(headers, nonce.value)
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

/** A retry is scoped to the route and visitor. The route may override the plugin's retention. */
function runOnce(
  retry: ReturnType<typeof idempotencyCode> | undefined,
  ctx: RequestContext,
  routeId: string,
  setting: import('#router').EndpointModule['idempotent'],
  run: () => Promise<Response>,
): Promise<Response> {
  if (!setting) return run()
  if (!retry) throw missingBuiltin('idempotency', 'idempotent')
  const visitor = sessionId(ctx) ?? clientAddress(ctx.request, ctx.platform) ?? ''
  return retry(ctx, `${routeId}:${visitor}`, setting, run)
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

/** ETag + 304 for pages when `app.etag` is on (`tag`), and no body for HEAD, whatever the runtime does with it. */
function finish(
  request: Request,
  response: Response,
  tag: ((body: string | Uint8Array) => string) | undefined,
): Response {
  const method = request.method
  if (method !== 'GET' && method !== 'HEAD') return response
  const body = bodies.get(response)
  if (
    tag &&
    body !== undefined &&
    response.status === 200 &&
    !response.headers.has('etag') &&
    !response.headers.get('cache-control')?.includes('no-store')
  ) {
    const value = tag(body)
    response.headers.set('etag', value)
    if (noneMatch(request.headers.get('if-none-match'), value)) {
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
  return editHeaders(response, (h) => h.set('vary', vary))
}

/** `edit` applied to the response's headers, or to a copy's when they are immutable (a fetched response). */
function editHeaders(response: Response, edit: (headers: Headers) => void): Response {
  try {
    edit(response.headers)
    return response
  } catch {
    if (isUpgrade(response)) return response
    const out = new Response(response.body, response)
    edit(out.headers)
    const body = bodies.get(response)
    if (body !== undefined) bodies.set(out, body)
    return out
  }
}

/**
 * An endpoint's answer, whatever gave it (the handler, a hook, a guard, an error): its operation's `Deprecation`
 * and `Sunset` where it set none, and `Vary` on the version header when `api.version` picks endpoints by it.
 * `operation` is `null` for a page's answer, which gets neither.
 */
function endpointAnswer(
  response: Response,
  operation: Operation | undefined | null,
  versionHeader: string | undefined,
): Response {
  if (operation === null) return response
  const missing = lifecycleOf(operation).filter(([k]) => !response.headers.has(k))
  const out = missing.length
    ? editHeaders(response, (h) => {
        for (const [k, v] of missing) h.set(k, v)
      })
    : response
  return versionHeader ? varyOn(out, versionHeader) : out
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
  own: RouteCss | undefined,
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
        `${documentStart(app, head, ctx.islands, true, extras, path, nonce, own)}${stream.shell}${newState(true)}${wake()}`,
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

/**
 * Creates the request handler for an app: a plain `(Request) => Response`, runnable anywhere. Every built-in
 * plugin's code is there, used as the options ask (`cors`, `rateLimit`, `cdn`, `etag`, `security`).
 */
export function createHandler(app: App): Handler {
  return createAppHandler({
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
  const match = createMatcher(app.routes)
  // `server.fetch`: the limits of the app's own `fetch` calls (`./outbound.ts`).
  configureFetch(app.options?.fetch)
  const dev = app.options?.dev ?? false
  const cors = app.options?.cors || null
  // Without rules from the build (an app made by hand), no headers: security headers are sent only when asked for.
  const headerRules = app.options?.headers ?? []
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
  // Off unless the app asks (`app.cdn`, or `cdn` in src/hooks.ts, which wins), and never in dev.
  const cdn = app.options?.dev ? undefined : app.options?.cdn
  const ownCdn = app.options?.dev ? undefined : app.hooks?.cdn
  const cdnTag = ownCdn ? ownCdn.tagHeader : cdn ? code.cache?.tagHeader(cdn) : undefined
  const cdnPurge = cdn ? code.cache?.purge : undefined
  /** `security.cspNonce`: a nonce per request, in the policy and on Fyrqo's scripts. */
  const nonces = wantsNonce(headerRules) ? code.securityHeaders : undefined
  /** `security.report`: pages compared with the build's inventory, after the response. */
  const reports = app.options?.securityReport
  const checkPage = reports ? code.securityHeaders?.checkPage : undefined
  /** `app.etag`: a tag on buffered answers, and 304s. */
  const tag = (app.options?.etag ?? ETAG) ? code.etag : undefined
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
  /** Deferred work (`ctx.defer`, `background()`) still running, across requests; past `app.deferMaxTasks`, it waits. */
  let pending = 0
  const deferMax = app.options?.deferMaxTasks ?? BACKGROUND_MAX_TASKS
  /** Logs an unexpected error and tells `handleError`, which can't break the answer. */
  const report = (
    error: unknown,
    ctx: HookContext,
    where: 'request' | 'stream' | 'regenerate' | 'error-page' | 'background',
    status: number,
    label: string,
  ): void => {
    // A stream cut short by its client: not the app's error (a request's is answered in `fromThrown`).
    if (where === 'stream' && clientGone(error, ctx.request)) return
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
  // The app's own drivers (`drivers` in src/hooks.ts) are made on first use, once the host's bindings are known.
  const data = createData(app.options?.data, () => bindings, app.hooks?.drivers)
  // The broker between instances (`drivers.pubsub`), if the app has one: `sync` stores and channel rooms use it.
  const pubsub = createPubSub(app.hooks?.drivers, () => bindings)
  installStoreSync(pubsub)
  // `codecs` in src/hooks.ts: checked now, bound to each endpoint's context (`route()` reads bodies with them).
  const codecs = app.hooks?.codecs === undefined ? undefined : checkCodecs(app.hooks.codecs)
  const withCodecs = <C extends RequestContext>(ctx: C): C => {
    if (codecs) bindCodecs(ctx, requestCodecs(codecs, ctx.request, { json, buffered }))
    return ctx
  }
  const jobs = appJobs({
    jobs: app.jobs,
    options: app.options?.jobs,
    data,
    hasDb: app.options?.data?.db !== undefined || app.hooks?.drivers?.db !== undefined,
    bindings: () => bindings,
    bind: (platform) => {
      bindings = platformEnv(platform) ?? bindings
    },
    report: (error, ctx) => {
      const failed = (e: unknown) => console.error('[fyrqo] handleError failed:', e)
      try {
        const out = app.hooks?.handleError?.({
          error,
          ctx,
          status: 500,
          where: 'job',
          job: ctx.job,
        })
        if (out instanceof Promise) out.catch(failed)
      } catch (e) {
        failed(e)
      }
    },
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
  const builtins = new Map((app.options?.builtins ?? []).map((b) => [b.path, b]))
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
    return app.routes.some(
      (r) => r.page !== undefined && routeKept(built, r.pattern) && routeKept(deployed, r.pattern),
    )
  }

  const fallbacks = (app.fallbacks ?? []).map((f) => ({
    ...f,
    test: createPrefixMatcher(f.pattern),
  }))

  const cached = responseCache({
    store: storeOf(app.options?.cache, () => bindings),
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
                const v = bindings?.[name] ?? readEnv(name)
                return typeof v === 'string' ? v : undefined
              }),
          }
        : {}),
  })
  const defaultStale = app.options?.revalidate?.stale ?? REVALIDATE_STALE

  /**
   * `ctx` for a shared copy: the copy is for everyone, so nothing of the visitor who caused it gets in. The request
   * has no cookie or other header of theirs, and `locals` is empty (the hooks filled it for that visitor). What
   * remains is what the cache key names: the URL, its params and typed query, and the locale.
   */
  function shared(ctx: RequestContext, request: Request, headers: Headers): RequestContext {
    return {
      // Not the visitor's nonce either: the copy serves requests with nonces of their own.
      ...withoutNonce(ctx),
      request,
      locals: requestLocals(),
      setHeader: (k, v) => headers.set(k, v),
      cookies: createCookies(request, headers),
      session: noSession,
    }
  }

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
          page,
          route.layouts,
          shared(ctx, request, headers),
          headers,
          route.loading,
          cacheControl,
        )
      },
      alone: () =>
        renderPage(page, route.layouts, ctx, requestHeaders, route.loading, cacheControl),
    }
  }

  /**
   * Runs layout loaders (and the leaf's) in parallel, then renders the document. `leafLoads`: the leaf has a loader
   * of its own (an error page's data is its props), so that `load` is timed only when a loader ran.
   */
  async function renderTree(
    leaf: { head?: unknown },
    layouts: LayoutModule[],
    ctx: RequestContext,
    headers: Headers,
    status: number,
    loadLeaf: () => unknown,
    leafLoads: boolean,
    view: (data: unknown) => unknown,
  ): Promise<Response> {
    const loading = () => Promise.all([...layouts.map((l) => l.loader?.(ctx)), loadLeaf()])
    const loads = leafLoads || layouts.some((l) => l.loader !== undefined)
    const results = await (loads ? timed(ctx.request, 'load', loading) : loading())
    return timed(ctx.request, 'render', () =>
      renderDocument(leaf, layouts, ctx, headers, status, view, results),
    )
  }

  /** The document of a page whose loaders have run (`results`: the layouts' data, then the leaf's). */
  async function renderDocument(
    leaf: { head?: unknown },
    layouts: LayoutModule[],
    ctx: RequestContext,
    headers: Headers,
    status: number,
    view: (data: unknown) => unknown,
    results: unknown[],
  ): Promise<Response> {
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
    // `trailingSlash: 'ignore'`: `/about/` serves the page too, so it names `/about` as the one to index (with
    // `i18n`, its own canonical link does).
    if (
      status < 400 &&
      slashes === 'ignore' &&
      !i18n &&
      !(head.links ?? []).some((l) => l.rel === 'canonical')
    )
      head.links = [
        ...(head.links ?? []),
        {
          rel: 'canonical',
          href: `${prerender ? '' : ctx.url.origin}${ctx.url.pathname}${ctx.url.search}`,
        },
      ]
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
        if (status < 400)
          extras.seo = seoTags(
            o,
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
    // `css.split`: the route's own stylesheet (an error page under a route links it too).
    const own = ctx.route.id === null ? undefined : app.manifest.routeCss?.[ctx.route.id]
    // Prerendering (static files) waits for everything: the file must be complete HTML.
    if (prerender) {
      const body = await renderToStringAsync(render, renderCtx, timeout)
      const state = renderCtx.scope ? collectState(renderCtx.scope) : null
      return htmlResponse(
        document(
          app,
          head,
          body,
          renderCtx.islands,
          state,
          extras,
          ctx.url.pathname,
          ctx.nonce,
          own,
        ),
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
          own,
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
      own,
      (e) => report(e, ctx, 'stream', status, 'streaming failed'),
    )
  }

  async function renderPage(
    page: PageModule,
    layouts: LayoutModule[],
    ctx: RequestContext,
    headers: Headers,
    loading: LoadingModule | undefined,
    /** `Cache-Control` from the route's rules, else the framework's default for pages. */
    cache: string | undefined,
  ): Promise<Response> {
    let form: unknown
    let status = 200
    const method = ctx.request.method
    if (method !== 'GET' && method !== 'HEAD') {
      if (!page.action)
        return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, HEAD' } })
      if (csrf && crossSite(ctx, trusted)) {
        ctx.audit('csrf.refused', { path: ctx.url.pathname })
        return new Response('Cross-site form submission', { status: 403 })
      }
      // An action made with `implement()` or `route()` validates the post: invalid input renders the page again,
      // with the values and field errors as `form`, and a 400 (RFC 0019).
      const submit = page.action['~submit']
      const outcome = submit ? await submit(ctx) : { value: await page.action(ctx) }
      if ('invalid' in outcome) {
        form = outcome.invalid
        status = 400
      } else if (outcome.value instanceof Response) return withHeaders(outcome.value, headers)
      else form = outcome.value
    }
    const response = await renderTree(
      page,
      layouts,
      ctx,
      headers,
      status,
      () => page.loader?.(ctx),
      page.loader !== undefined,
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
      response.headers.set('cache-control', cache ?? CACHE_PAGE)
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
        return await renderTree(
          boundary.page,
          layouts,
          ctx,
          headers,
          status,
          () => props,
          false,
          view,
        )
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
    if (clientGone(thrown, ctx.request)) return goneResponse(ctx.request, dev)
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
    if (!wantsHtml(ctx.request) || (!route?.page && !pagesServed(ctx.platform)))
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
    // A host's (or an outside scheduler's) cron tick, when the app has jobs and the secret is set.
    const cron = jobs?.cron(request, platform, envReader(platform))
    if (cron) return cron
    // `app.trailingSlash`: a 308 to the other form, or (`always`, `ignore`) routes see the path without its slash.
    const slash = trailingSlash(url.pathname, slashes)
    if (slash && 'redirect' in slash) return redirect(slash.redirect + url.search, 308)
    if (slash) url.pathname = slash.path
    const headers = new Headers()
    // The locale, before hooks (they see `ctx.locale`); routes match the path without its prefix.
    const country = i18n?.o.countries
      ? (field(platform, 'country') ?? field(field(platform, 'cf'), 'country'))
      : null
    const loc = i18n
      ? i18n.rt.resolveLocale(i18n.o, {
          url: url.href,
          cookie: request.headers.get('cookie'),
          acceptLanguage: request.headers.get('accept-language'),
          userAgent: request.headers.get('user-agent'),
          country: typeof country === 'string' ? country : null,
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
    const locals = requestLocals()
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
      audit,
      defer,
      setHeader: (name, value) => headers.set(name, value),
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
            return fromThrown(e, unrouted(base), headers, null)
          }
        }
      : (): Promise<Response> => run(base)
    return inRequest(url, loaded, waitFor, answer)
  }

  /**
   * Runs a request's answer in its scope: one instance of each store for its hooks, guards, loaders, actions,
   * endpoints and renders (made here, so a render's copy of the scope shares it), the session's part only when there
   * is one. Waits for the deferred work past `app.deferMaxTasks`, then writes the session.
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

  /** A channel connection's `before` hooks: the answer of one that refused it, else `undefined`. */
  async function channelHooks(
    ctx: HookRequestContext,
    mod: ChannelModule,
    headers: Headers,
  ): Promise<Response | undefined> {
    const before = hooksOf(app.hooks?.before, [], layoutBefore, mod.before)
    if (before.length === 0) return undefined
    try {
      const early = await timed(ctx.request, 'hooks', () => runBefore(before, ctx))
      return early && withHeaders(early, headers)
    } catch (e) {
      return fromThrown(e, ctx, headers, null)
    }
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
        const ctx: HookRequestContext = withPluginValues(
          Object.assign(base, { params: {}, search: {}, route: channelInfo(name) }),
        )
        if (crossSite(ctx, trusted))
          return new Response('Cross-site channel connection', { status: 403 })
        // Opening a connection runs the hooks a route would: `src/hooks.ts`'s `before`, then the channel's own. An
        // SSE session's frames (POST) belong to a connection they let through.
        const refused = request.method === 'GET' ? await channelHooks(ctx, mod, headers) : undefined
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
    }
    const builtin = builtins.get(url.pathname)
    if (builtin && (request.method === 'GET' || request.method === 'HEAD')) {
      headers.set('content-type', builtin.type)
      headers.set('cache-control', CACHE_BUILTIN)
      return new Response(request.method === 'HEAD' ? null : builtin.body, { headers })
    }
    let found: ReturnType<typeof match>
    let byVersion = false
    try {
      // `api.version`: the endpoint of the version the request's header (or the default) names, when there is one.
      const picked = versionPick(request, url.pathname, base.platform)
      byVersion = picked !== null
      found = picked ?? match(loc ? loc.path : url.pathname)
    } catch (e) {
      // `/blog/%E0`: a malformed escape in a param is the client's error (400), as in Rust.
      if (!(e instanceof URIError)) throw e
      return fromThrown(error(400, 'Malformed URL'), unrouted(base), headers, null)
    }
    // `/es-xx/…`, a locale the app doesn't have: not the source's page under another URL.
    const unknownLocale =
      loc?.notFound && found?.route.pattern.split('/')[1] !== url.pathname.split('/')[1]
    if (
      !found ||
      (!byVersion && (unknownLocale || !isServed(loc ? loc.path : url.pathname, base.platform)))
    ) {
      return fromThrown(notFound(), unrouted(base), headers, null)
    }
    // The request's context itself, not a copy: a spread would read every getter on it, and the request id is one
    // so that a request nobody logs or reports draws none.
    const ctx: HookRequestContext = withPluginValues(
      Object.assign(base, {
        params: found.params as Params,
        search: {},
        route: routeInfo(found.route),
      }),
    )
    const { route } = found
    if (reports) routeOfRequest.set(request, route.pattern)
    const record = observed(request)
    if (record) record.route = route.pattern
    let leafAfter: readonly After[] | undefined
    const read = request.method === 'GET' || request.method === 'HEAD'
    const wantsPage = route.page !== undefined && read && wantsHtml(request)
    // The route's rules (RFC 0019 §7): the config's path rules, its layouts', its own, its method's. An endpoint
    // picked by its version header has its version's route, so its rules.
    const own = rulesFor(route, targetOf(route, request.method, wantsPage), url.pathname)
    answeredBy.set(request, own)
    /**
     * The endpoint's operation for this method; `null` for a page. Known before anything answers: the search's
     * 400 and a timeout's 504 are the endpoint's answers too, as on the Rust runtime.
     */
    const operation: Operation | undefined | null =
      route.endpoint && !wantsPage ? operationOf(route.endpoint, request.method) : null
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
        // A page and an endpoint at one URL: `Accept` picks the answer, so caches must key on it.
        const negotiated = read && route.page !== undefined && route.endpoint !== undefined
        const answer = (response: Response): Response =>
          negotiated ? varyOn(response, 'Accept') : response
        // A page at a URL without its locale: to the reader's locale's URL.
        if (
          wantsPage &&
          loc?.notFound &&
          i18n?.o.pages &&
          (loc.path !== url.pathname || !i18n.o.routing.startsWith('prefix'))
        )
          return answer(await fromThrown(notFound(), unrouted(base), headers, null))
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
        const limiter = app.options?.rateLimit || own.rateLimit ? rateLimiter(code) : undefined
        const limits = limiter?.matching(app.options?.rateLimit, url.pathname)
        if (limits && own.rateLimit) limits.push([own.rateLimit.name, own.rateLimit.rule])
        if (limiter && limits && limits.length > 0) {
          const limited = await limiter.check(
            limits,
            ctx.kv,
            (key) =>
              (key === 'session' ? sessionId(ctx) : undefined) ??
              clientAddress(request, ctx.platform),
            Date.now(),
          )
          if (limited.retryAfter !== undefined) {
            ctx.audit('rate.limited', { route: route.id })
            return answer(limiter.refuse(limited))
          }
          for (const [k, v] of limited.headers) headers.append(k, v)
        }
        // A missing credential is a 401 before the guards and hooks that would verify it, and before `bodyLimit`:
        // the check reads headers only, a body without `Content-Length` is not read for a client that may not call
        // the operation, and that client learns nothing of its limits (as Fastify, whose auth runs in `onRequest`,
        // before the body is parsed and its limit checked).
        const denied = operation && unauthorized(apiOptions, operation, ctx)
        if (denied) return answer(withHeaders(denied, headers))
        // A form posted to an endpoint from another site (CSRF; JSON can't be sent cross-site without CORS) next: it
        // carries the visitor's cookies, so it passes the 401 when the scheme is a cookie. Like the 401 it reads
        // headers only, so it is refused before its body is read and before any guard or hook of the app runs.
        if (csrf && route.endpoint && !wantsPage && isForm(request) && crossSite(ctx, trusted)) {
          ctx.audit('csrf.refused', { path: ctx.url.pathname })
          return new Response('Cross-site form submission', { status: 403 })
        }
        // `bodyLimit`: a body over it is refused before anything of the app reads it.
        if (own.bodyLimit !== undefined) {
          const limited = await limitBody(ctx.request, own.bodyLimit)
          if (limited instanceof Response) return answer(limited)
          ctx.request = limited
        }
        // The plugins (RFC 0031) enter here, after what refuses a request on its headers alone (429, 401, the CSRF
        // 403, 413): a refused request runs nothing of theirs. Their rules are the route rules' own levels.
        const entering = app.plugins?.enter(ctx, own)
        const entered = entering && (await entering)
        if (entered) return answer(withHeaders(entered, headers))
        const guarding = guard(route, ctx, leaf)
        const guarded = guarding && (await guarding)
        if (guarded) return answer(withHeaders(guarded, headers))
        leafAfter = leaf?.after
        const before = hooksOf(app.hooks?.before, route.layouts, layoutBefore, leaf?.before)
        const early =
          before.length > 0
            ? await timed(request, 'hooks', () => runBefore(before, ctx))
            : undefined
        if (early) return answer(withHeaders(early, headers))
        const once = (run: () => Promise<Response>) =>
          runOnce(retry, ctx, route.id, leaf?.idempotent, run)
        if (route.endpoint && !wantsPage) {
          // Headers the hooks set (a rotated session cookie…) go on the endpoint's answer too.
          const endpoint = route.endpoint
          withCodecs(ctx)
          // An endpoint picked by its version header is answered for this request alone: the cache keys on the URL.
          const fromCache = byVersion ? undefined : cachedRoute(route, ctx, headers, endpoint, own)
          if (fromCache) return answer(await cached.serve(fromCache, ctx))
          return answer(
            withHeaders(
              await once(() => checkedAnswer(app, route, endpoint, ctx, own.cache)),
              headers,
            ),
          )
        }
        const fromCache = cachedRoute(route, ctx, headers, undefined, own)
        if (fromCache) return answer(await cached.serve(fromCache, ctx))
        const page = route.page
        if (page)
          return answer(
            await once(() =>
              renderPage(page, route.layouts, ctx, headers, route.loading, own.cache),
            ),
          )
        return new Response('Method Not Allowed', { status: 405 })
      } catch (e) {
        return fromThrown(e, ctx, headers, route)
      }
    }
    // `timeout`: past it, the 504 error page; the route's work goes on, its answer unused. Either is the
    // endpoint's answer: its operation's `Deprecation`, `Sunset` and `Vary` on the version header.
    const response = endpointAnswer(
      own.timeout === undefined
        ? await routed()
        : await within(routed(), own.timeout, () =>
            fromThrown(error(504, 'Gateway Timeout'), ctx, headers, route),
          ),
      operation,
      apiOptions?.version?.header,
    )
    const after = hooksOf(app.hooks?.after, route.layouts, layoutAfter, leafAfter)
    let out = response
    if (after.length > 0)
      try {
        out = await timed(request, 'hooks', () => runAfter(after, ctx, response))
      } catch (e) {
        out = await fromThrown(e, ctx, headers, route)
      }
    // The plugins' `after` hooks (RFC 0031), outside the app's: those that entered, last first.
    return app.plugins
      ? app.plugins.leave(ctx, out, (e) => fromThrown(e, ctx, headers, route))
      : out
  }

  let initialized: Promise<void> | undefined
  const init = (env?: Record<string, unknown>): Promise<void> => {
    const hook = app.hooks?.init
    initialized ??= hook
      ? Promise.resolve().then(async () => void (await hook({ env: env ?? {} })))
      : Promise.resolve()
    return initialized
  }
  /**
   * `api.version`: the served endpoint of the version the request's header (or the default) names at `path`;
   * `null` when there is none, and the path is routed as it is.
   */
  const versionPick = (
    request: Request,
    path: string,
    platform: unknown,
  ): ReturnType<typeof match> => {
    const versioned = versionPath(apiOptions?.version, request, path)
    const picked = versioned === undefined ? null : match(versioned)
    return versioned !== undefined && picked?.route.endpoint && isServed(versioned, platform)
      ? picked
      : null
  }
  /** The CORS of a preflight: its path's, and the route's for the method it asks about. */
  const preflightCors = (request: Request, platform: unknown): Spec.CorsOptions | undefined => {
    const path = canonicalPath(new URL(request.url).pathname, slashes)
    let found: ReturnType<typeof match> | undefined
    try {
      // Under `api.version`, the route a request with these headers gets: a browser's preflight has no version
      // header, so the default version's.
      found = versionPick(request, path, platform) ?? match(path)
    } catch {
      found = undefined
    }
    const asked = (request.headers.get('access-control-request-method') ?? '').toUpperCase()
    const route = found?.route ?? null
    const target = route?.endpoint && Reflect.get(route.endpoint, asked) ? asked : 'page'
    return rulesFor(route, target, path).cors || undefined
  }
  const respond: Handler = async (request, platform) => {
    // On hosts that never call `init` first (Workers, functions), the first request runs it.
    if (app.hooks?.init) await init(envOf(platform))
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
        )
      if (reports && checkPage) reportChanges(reports, checkPage, request, response, platform)
      // The route's CORS, else its path's (a request no route answered).
      const allowed = own
        ? own.cors
        : rulesFor(null, 'page', canonicalPath(new URL(request.url).pathname, slashes)).cors
      return allowed && code.cors ? code.cors.withCors(request, response, allowed) : response
    } catch (e) {
      if (e instanceof Response) return e
      if (clientGone(e, request)) return goneResponse(request, dev)
      console.error('[fyrqo]', e)
      // Still with the security headers: an error page is a page.
      const failed = plainError(500, dev && e instanceof Error ? e.message : 'Something went wrong')
      return headerRules.length > 0 ? withHeaderRules(request, failed, headerRules) : failed
    }
  }
  /** A page compared with the inventory, in the background: its text is read from a copy, never from the answer. */
  const reportChanges = (
    options: Spec.SecurityReportOptions,
    check: typeof securityCode.checkPage,
    request: Request,
    response: Response,
    platform: unknown,
  ): void => {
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
  respond.served = isServed
  if (jobs) respond.jobs = jobs
  if (app.hooks?.init) respond.init = init
  // `onStart` and `onStop` (RFC 0031 §5): passed in by an app that has them, so one without bundles none of it.
  return app.lifecycle?.(respond, app, () => contextStores(data)) ?? respond
}

/**
 * The built-in plugins' code the handler was made with, checked against the options: an option set without its code
 * is an error now, never a feature quietly off.
 */
function builtinCode(app: App): BuiltinCode {
  const code = app.builtins ?? {}
  const o = app.options
  // Access and limits refuse to start without their code; ETags and CDN purge are off, with a warning.
  const need = (name: keyof BuiltinCode, option: string, set: unknown, security = true): void => {
    if (!set || code[name]) return
    const missing = missingBuiltin(name, option)
    if (security) throw missing
    console.warn(`${missing.message}; it is off`)
  }
  need('sessions', 'session', o?.session)
  need('cors', 'cors', o?.cors)
  need('rateLimit', 'rateLimit', o?.rateLimit)
  need('cache', 'cdn', o?.cdn && !o.dev, false)
  need('etag', 'etag', o?.etag ?? ETAG, false)
  need('securityHeaders', 'securityReport', o?.securityReport)
  need('securityHeaders', 'headers (a CSP nonce)', wantsNonce(o?.headers ?? []))
  return code
}

/**
 * The rate limiter, for a request whose rules have one. A route's `rateLimit` the build did not see (the handler was
 * made without the code) refuses the request: a limit is never skipped.
 */
function rateLimiter(code: BuiltinCode): NonNullable<BuiltinCode['rateLimit']> {
  if (code.rateLimit) return code.rateLimit
  throw missingBuiltin('rateLimit', 'rules.rateLimit')
}

/** The host's `env` bindings on a platform object, if it has them. */
function envOf(platform: unknown): Record<string, unknown> {
  return { ...platformEnv(platform) }
}

/** The context of a request no route matched (an error page for it): no params, `ctx.route.id` is `null`. */
const NO_ROUTE: RouteInfo = Object.freeze({ id: null })
const unrouted = (base: HookContext): RequestContext =>
  withPluginValues({ ...base, params: {}, search: {}, route: NO_ROUTE })

/** `ctx.route` of a channel connection: the channel's path. */
const channelInfos = new Map<string, HookRequestContext['route']>()
function channelInfo(name: string): HookRequestContext['route'] {
  let info = channelInfos.get(name)
  if (!info) {
    info = Object.freeze({ id: `${CHANNEL_PREFIX}${name}` })
    channelInfos.set(name, info)
  }
  return info
}

/** The route a request matched, for `security.report`. */
const routeOfRequest = new WeakMap<Request, string>()

/** `ctx.route` of a route: one object per route, made when first matched. */
const routeInfos = new WeakMap<RouteDef, HookRequestContext['route']>()
function routeInfo(route: RouteDef): HookRequestContext['route'] {
  let info = routeInfos.get(route)
  if (!info) {
    info = Object.freeze({ id: route.pattern })
    routeInfos.set(route, info)
  }
  return info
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
  return guards.length > 0
    ? timed(ctx.request, 'guard', () => runGuards(route, ctx, guards))
    : undefined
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

/** An endpoint's answer, with the `cache` of its rules when the handler set no `Cache-Control`. */
async function answerEndpoint(
  mod: EndpointModule,
  ctx: RequestContext,
  cache: string | undefined,
): Promise<Response> {
  const response = await callEndpoint(mod, ctx)
  if (cache === undefined || response.headers.has('cache-control')) return response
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
async function checkedAnswer(
  app: App,
  route: RouteDef,
  mod: EndpointModule,
  ctx: RequestContext,
  cache: string | undefined,
  call: typeof answerEndpoint = answerEndpoint,
): Promise<Response> {
  const response = await call(mod, ctx, cache)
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
  const out = await timed(ctx.request, 'handler', async () => fn(ctx))
  // Data rather than a `Response`: written by `Accept`, when the app has `codecs`.
  const codecs = out instanceof Response ? undefined : codecsOf(ctx)
  return codecs ? codecs.respond(out) : answerFor(out, ctx.request)
}
