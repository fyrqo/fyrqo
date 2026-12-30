/** Request, hook and application contracts shared by the server's runtime modules. */
import type { PageFile } from '#config/paths'
import type { Drivers } from '#data'
import type { JobContext, JobInfo, JobsConfig, JobsHost } from '#jobs'
import type { channelSenders } from '#realtime/senders'
import type { ChannelModule } from '#realtime/server'
import type {
  After,
  AuditEvent,
  Before,
  Fallback,
  PageModule,
  PluginContext,
  RouteDef,
  RouteInfo,
} from '#router'
import type { Codec } from '#router/codecs'
import type { CopyShelf, WorkerLine } from '#serve/types'
import type * as Spec from '#spec'
import type { ClientManifest } from '#spec'
import type { BuiltinCode } from './builtins.ts'
import type { CacheEntry, CacheStore } from './cache.ts'
import type { CdnPurge } from './cdn.ts'
import type { I18nRuntime } from './i18n.ts'
import type { SecurityReporter } from './inventory.ts'
import type { AppJobs } from './jobs.ts'
import type { PluginHost, RunningApp, serverLifecycle } from './plugins.ts'
import type { SessionSettings } from './session.ts'
import type { useShelf } from './shelf.ts'
import type { joinWorkers } from './workers.ts'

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

/** What `handle` in `src/hooks.ts` receives: the request before its route runs, so without `params` and `search`. */
// `handle` runs before the plugins: none of their values yet.
export type HookContext = Omit<PluginContext, 'params' | 'search' | 'route'> & {
  /**
   * The route that will answer, as the hooks after `handle` see it: `ctx.route.id` is `'/v2/users'` also for `/users`
   * with a version header, and `'/blog/[slug]'` also behind a locale prefix. `null` where no route answers (a 404).
   */
  route: RouteInfo
}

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
 * rendering, streaming, regeneration, error pages, channels), to report it (Sentry, your own system). What it returns
 * is not used, and an error it throws is logged, never shown.
 */
export type HandleError = (
  input:
    | {
        error: unknown
        ctx: HookContext
        /** The status the visitor gets (500 for most; 200 when a streamed region or a regeneration failed). */
        status: number
        /** Where it happened. */
        where: 'request' | 'stream' | 'regenerate' | 'error-page' | 'background' | 'channel'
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
 * `init` in `src/hooks.ts`: runs before the first request is answered (connections, caches, checks). The server's
 * readiness check is 503 until it has finished. One that throws keeps the instance out of rotation and runs again after
 * a pause, until it works.
 */
export type Init = (input: { env: Record<string, unknown> }) => unknown

/**
 * `ready` in `src/hooks.ts`: asked by the server's readiness check (`server.health`), once the app has started. While
 * it throws, or takes longer than `server.health.timeout`, the check answers 503 and no traffic comes. One runs at a
 * time, for all who ask. What it returns counts for nothing.
 */
export type Ready = (app: RunningApp) => unknown

/**
 * `audit` in `src/hooks.ts`: where `ctx.audit` events go (your audit log, kept apart from the normal logs). The host
 * waits for what it promises; an event it fails on is one JSON line on standard error.
 */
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
  /** Asked by the readiness check: a throw is a 503. */
  ready?: Ready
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
  /** The code of `ctx.channels`: the entry the build writes passes it when the app has channels. */
  senders?: typeof channelSenders
  /** The host the app was built for, when that keeps no connections (`vercel`). */
  channelsHost?: string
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
   * `joinWorkers`, for a server that can start several workers: what one revalidates or changes in an `app` store
   * reaches the others. Passed in, so an app for other hosts bundles none of it.
   */
  workers?: typeof joinWorkers | undefined
  /** `useShelf`, for a server with a program in front of it that gives out fresh copies of its answers. */
  shelf?: typeof useShelf | undefined
  /**
   * The built-in plugins' code (RFC 0031 §1) for `createAppHandler`: each part only when the app uses it, so an app
   * without them bundles none of it. `createHandler` passes every part.
   */
  builtins?: BuiltinCode | undefined
}

export type Handler = ((request: Request, platform?: unknown) => Promise<Response>) & {
  /**
   * Runs `init` from `src/hooks.ts` once (later calls get the same promise); servers call it at start. After one that
   * failed, the next call runs it again.
   */
  init?(env?: Record<string, unknown>): Promise<void>
  /** Runs `ready` from `src/hooks.ts`: rejects while the app is not ready. Set only when there is one. */
  ready?(env: Record<string, unknown>): Promise<void>
  /**
   * Runs `onStart` of the plugins, then of `src/hooks.ts` (once; later calls get the same promise). Servers call it
   * before they accept connections; it rejects when one throws. Set only when something has `onStart` or `onStop`.
   */
  start?(env?: Record<string, unknown>): Promise<void>
  /** Runs `onStop` of `src/hooks.ts`, then of the plugins, last first. Servers call it once they stop accepting. */
  stop?(): Promise<void>
  /** Whether this deployment serves the route path `path` (its route lists). */
  served(path: string, platform?: unknown): boolean
  /**
   * What the app knows of the file at `address`, a prerendered page or one of the app's own: servers ask before they
   * send it. `null`: a page this deployment leaves out (its route lists), and the app answers.
   */
  page(request: Request, address: string, platform?: unknown): PageFile | null
  /** The app's jobs (`src/jobs`): servers start their runner, Workers hand them queue batches and cron ticks. */
  jobs?: JobsHost
  /** Ends the connections to the app's channels, each with its `leave`. Servers call it when they stop. */
  closeChannels?(): Promise<void>
  /** `bindings` of the config: servers have them in their `env`. */
  bindings?: Readonly<Record<string, unknown>>
  /** With several workers on one machine: the server gives the app its line to the others, before it listens. */
  workers?(line: WorkerLine): Promise<void>
  /** With a program in front of the app that gives out fresh copies of its answers: the server says where they go. */
  shelf?(shelf: CopyShelf): void
  /**
   * Tells the app (`handleError`, the log) of an error that reached the server in its place. `false`: the runtime does
   * not know which request it came from.
   */
  failed?(error: unknown, where: 'stream' | 'background', what: string): boolean
  /** The pattern of the route that answers at `path`; `undefined` for none that this deployment serves. */
  route?(path: string, env: Record<string, unknown>): string | undefined
}
