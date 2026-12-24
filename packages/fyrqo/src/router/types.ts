/** Shapes of route modules under `src/routes`. */

import type { CHANNEL_PREFIX } from '#config/defaults'
import type { JSX } from '#core'
import type { Database, DriverInput, FileStore, KvStore } from '#data'
import type { Jobs } from '#jobs'
import type { ServerChannels } from '#realtime/senders'
import type { TlsPeer } from '#spec'
import type { HttpError } from './answers.ts'
import type { RouteDocs } from './docs.ts'
import type { PluginValues } from './plugins.ts'

export type { TlsPeer }

import type { CacheHeader, Prerender, Revalidate } from './render-options.ts'
import type { Rules } from './rules.ts'

export type Params = Record<string, string>

/** What Fyrqo's own servers pass with each request. The host functions pass the address, where the host tells it. */
interface ServerPlatform {
  /** The visitor's address: the connection's, or the one a trusted proxy names (`server.trustProxy`). */
  clientAddress?: string | undefined
  /** The id the server gave the request (`requestId`). `ctx.requestId` is there on every host. */
  requestId?: string | undefined
  /** With `server.telemetry`: `trace.traceparent` is the header for calls to other services. */
  trace?: { traceparent: string } | undefined
}

/**
 * What the host passes with each request. `fyrqo sync` adds Cloudflare's `env`, `ctx` and `cf`
 * (`.fyrqo/types/cloudflare.d.ts`), so `ctx.platform.env.DB` is typed without a cast. For another host, the app names
 * the `env` it reads in a declaration of its own.
 */
export interface Platform extends ServerPlatform {}

/**
 * The app's stores, for the types of `ctx.kv`, `ctx.db`, `ctx.files`, `ctx.kvs` and `ctx.dbs`. Empty here;
 * `fyrqo sync` fills it in from `drivers` in `src/hooks.ts` and the `data` options (`.fyrqo/types/data.d.ts`), so
 * a driver's own methods are there without a cast.
 */
// biome-ignore lint/suspicious/noEmptyInterface: augmented by generated declarations.
export interface DataRegistry {}

/** A driver of `drivers`, as `ctx` holds it: what its function returns, or the object itself. */
type Made<S, Fallback> = S extends (input: DriverInput) => infer R
  ? R extends Fallback
    ? R
    : Fallback
  : S extends Fallback
    ? S
    : Fallback
/** `drivers` in `src/hooks.ts`, once `fyrqo sync` has seen it. */
type OwnDrivers = DataRegistry extends { hooks: { drivers: infer D } } ? D : unknown
type Slot<K extends string, Fallback> = OwnDrivers extends { [P in K]?: infer S }
  ? Made<Exclude<S, undefined>, Fallback>
  : Fallback
/** `d1` has batches. */
type D1Driver = Database & Required<Pick<Database, 'dialect' | 'batch'>>
/** `sqlite` has transactions too. A function that takes `ctx.db` takes their `tx` as well. */
interface SqliteDriver extends D1Driver {
  transaction<T>(fn: (tx: SqliteDriver) => Promise<T>): Promise<T>
}
/** The built-in databases by the `driver` of their `data` option. */
interface BuiltInDatabases {
  sqlite: SqliteDriver
  d1: D1Driver
}
type DatabaseOf<Driver> = Driver extends keyof BuiltInDatabases
  ? BuiltInDatabases[Driver]
  : Database
/** The stores of the `data` options' `kvs` or `dbs`, by name. */
type OptionStores<K extends string> = DataRegistry extends { [P in K]: infer N }
  ? N
  : Record<never, never>
type OwnNamed<K extends string> = OwnDrivers extends { [P in K]?: infer R }
  ? Exclude<R, undefined>
  : Record<never, never>
type Named<K extends 'kvs' | 'dbs', Fallback> = [
  keyof OptionStores<K> | keyof OwnNamed<K>,
] extends [never]
  ? Readonly<Record<string, Fallback>>
  : {
      // A driver of the app's own takes the place of the option's. `drivers: Drivers` does not say which it has.
      readonly [N in keyof OptionStores<K>]: N extends keyof OwnNamed<K>
        ? Made<OwnNamed<K>[N], Fallback>
        : K extends 'dbs'
          ? DatabaseOf<OptionStores<K>[N]>
          : Fallback
    } & { readonly [N in keyof OwnNamed<K>]: Made<OwnNamed<K>[N], Fallback> }

/** `ctx.kv`: the `KvStore` of `data.kv`, or the type of `drivers.kv`. */
export type AppKv = Slot<'kv', KvStore>
/**
 * `ctx.db`: the `Database` of `data.db` (`batch` and `transaction` are there when its driver has them), or the type of
 * `drivers.db` (its own methods included).
 */
export type AppDatabase = [keyof OwnDrivers & 'db'] extends [never]
  ? DataRegistry extends { db: infer Driver }
    ? DatabaseOf<Driver>
    : Database
  : Slot<'db', Database>
/** `ctx.files`: the `FileStore` of `data.files`, or the type of `drivers.files`. */
export type AppFiles = Slot<'files', FileStore>
/** `ctx.kvs`: the named KV stores (`data.kvs`, `drivers.kvs`). */
export type AppKvs = Named<'kvs', KvStore>
/** `ctx.dbs`: the named databases (`data.dbs`, `drivers.dbs`). */
export type AppDbs = Named<'dbs', Database>

/** The app's locales (`i18n.locales`): `fyrqo sync` fills it in. */
// biome-ignore lint/suspicious/noEmptyInterface: augmented by the generated types
export interface Locales {}

/** A locale of the app (`'en' | 'es'`), or any string before `fyrqo sync` (or without `i18n`). */
export type Locale = [keyof Locales] extends [never] ? string : keyof Locales & string

/**
 * The routes of the app, by id (the URL pattern: `'/blog/[slug]'`). Empty here; `fyrqo sync`,
 * `fyrqo dev` and `fyrqo build` fill it in from `src/routes` (`.fyrqo/types/routes.d.ts`).
 */
// biome-ignore lint/suspicious/noEmptyInterface: augmented by generated declarations.
export interface Routes {}

/** Layouts by folder id: the URL pattern with route groups kept (`'/'`, `'/(app)'`, `'/blog'`). */
// biome-ignore lint/suspicious/noEmptyInterface: augmented by generated declarations.
export interface Layouts {}

/**
 * `src/hooks.ts`, as `fyrqo sync` writes it down (`.fyrqo/types/routes.d.ts`): the locals its `before` hooks return
 * type `ctx.locals` everywhere. Empty without the file.
 */
// biome-ignore lint/suspicious/noEmptyInterface: augmented by generated declarations.
export interface HooksFile {}

type Get<T, K> = K extends keyof T ? T[K] : never

/** Every route id: `'/'`, `'/blog/[slug]'`, `'/api/users/[id]'`… */
export type RouteId = keyof Routes & string
/** Ids of layouts (`+layout` files). */
export type LayoutId = keyof Layouts & string
/** Ids of routes with a `+page`. */
export type PageId = {
  [K in RouteId]: Get<Routes, K> extends { page: unknown } ? K : never
}[RouteId]
/** Ids of routes with a `+server` endpoint. */
export type EndpointId = {
  [K in RouteId]: Get<Routes, K> extends { endpoint: unknown } ? K : never
}[RouteId]

/** The params of a route or layout, as the matcher fills them in. */
export type RouteParams<R extends string> = R extends RouteId
  ? Get<Get<Routes, R>, 'params'>
  : R extends LayoutId
    ? Get<Get<Layouts, R>, 'params'>
    : never

type PageOf<R> = Get<Get<Routes, R>, 'page'>
type EndpointOf<R> = Get<Get<Routes, R>, 'endpoint'>
type LayoutOf<R> = Get<Get<Layouts, R>, 'module'>

/** What one returned value adds to `locals`: the `locals` of `{ locals }`, nothing for anything else. */
type LocalsIn<A> = A extends { locals: infer L } ? L : never
/** What one hook adds (a union when it returns one of several shapes); `unknown` when it adds nothing. */
type AddedBy<H> = H extends (...args: never[]) => infer R
  ? [LocalsIn<Awaited<R>>] extends [never]
    ? unknown
    : LocalsIn<Awaited<R>>
  : unknown

/**
 * What a list of `before` hooks adds to `ctx.locals`, all together: `HookLocals<typeof before[number]>`. Each hook's
 * `{ locals }` is read from its return type, so `return { locals: { user } }` types `ctx.locals.user`.
 */
export type HookLocals<H> = (H extends unknown ? (added: AddedBy<H>) => void : never) extends (
  added: infer I,
) => void
  ? I
  : never

/**
 * What a module's `export const before = [...]` adds; nothing without one. A plain array of hooks has one element
 * type, so a sync hook that returns nothing absorbs the others' (TypeScript's subtype reduction): such a list is
 * written `as const`, a tuple, and each hook keeps its type.
 */
type ModuleLocals<M> = [M] extends [never]
  ? unknown
  : [M] extends [{ before: readonly (infer H)[] }]
    ? HookLocals<H>
    : unknown
/** What the layouts of a chain (outermost first) add. */
type LayoutsLocals<Ids> = Ids extends readonly [infer Id, ...infer Rest]
  ? ModuleLocals<LayoutOf<Id>> & LayoutsLocals<Rest>
  : unknown

/**
 * `ctx.locals` of a route (`RouteLocals<'/admin/users'>`), a layout, or of any route (`RouteLocals`): what `Locals`
 * declares, plus what the `before` hooks that run for it return, `src/hooks.ts`'s first, then the layouts', then
 * the route's own (its page's and its endpoint's).
 */
export type RouteLocals<R = unknown> = Locals &
  ModuleLocals<Get<HooksFile, 'module'>> &
  (R extends RouteId
    ? LayoutsLocals<Get<Get<Routes, R>, 'layouts'>> &
        ModuleLocals<PageOf<R>> &
        ModuleLocals<EndpointOf<R>>
    : R extends LayoutId
      ? LayoutsLocals<Get<Get<Layouts, R>, 'layouts'>>
      : unknown)

/** A route id, or any string before `fyrqo sync` has written the routes. */
type AnyRouteId = [RouteId] extends [never] ? string : RouteId
/** `ctx.route.id` on a channel connection: the channel's path. */
type ChannelPath = `${typeof CHANNEL_PREFIX}${string}`

/**
 * `ctx.route`: the route the request matched. `id` is its id, the one `href()` and `PageProps<'/x'>` take
 * (`'/blog/[slug]'`); on a channel connection, the channel's path (`'/_fyrqo/ch/chat'`); `null` only where no route
 * matched (a 404 page, and its layouts' loaders).
 */
export interface RouteInfo<Id extends string | null = AnyRouteId | ChannelPath | null> {
  readonly id: Id
}

/** `ctx.route.id` of a context named by a route id: that id; named by a layout id, or by none, any route's. */
type RouteIdOf<R> = R extends RouteId ? R : AnyRouteId | ChannelPath | null

/**
 * What a schema (`s.object(…)`, or any Standard Schema) parses to, or accepts. `s.object` says
 * what it parses to with `~output`: keys with a default are always set.
 */
type SchemaTypes<S, Side extends 'input' | 'output'> = Side extends 'output'
  ? S extends { readonly '~output': infer O }
    ? O
    : StandardTypes<S, Side>
  : StandardTypes<S, Side>
type StandardTypes<S, Side extends 'input' | 'output'> = S extends {
  readonly '~standard': { readonly types?: infer T }
}
  ? NonNullable<T> extends { readonly [K in Side]: infer O }
    ? O
    : Record<string, never>
  : Record<string, never>

/** The `search` schema of a route module; `undefined` without one, or without the module (`never` extends all). */
type SearchOf<M> = [M] extends [never] ? undefined : M extends { search: infer S } ? S : undefined
type SearchSchema<R> = [SearchOf<PageOf<R>>] extends [undefined]
  ? SearchOf<EndpointOf<R>>
  : SearchOf<PageOf<R>>

/**
 * `ctx.search` / `props.search` of a route: what its module's `search` schema parses to (the
 * page's when it exports one, else the endpoint's), `{}` without one.
 */
export type SearchParams<R extends string> = [SearchSchema<R>] extends [undefined]
  ? Record<string, never>
  : SchemaTypes<SearchSchema<R>, 'output'>

/** What `href(route, params, { search })` accepts for a route's search. */
export type SearchInput<R extends string> = [SearchSchema<R>] extends [undefined]
  ? Record<string, SearchValue | readonly SearchValue[] | undefined>
  : Partial<SchemaTypes<SearchSchema<R>, 'input'>>

/** A value `href` can put in a query string. */
export type SearchValue = string | number | boolean

/** An answer to the request, in place of data: it counts the same returned or thrown. */
type Answer = Response | HttpError

/**
 * Loader data of a route (`LoaderData<'/blog/[slug]'>`) or a route module: what its `loader` resolves to, minus the
 * answers it may return (a `Response`, `error()`).
 */
export type LoaderData<Mod> = Mod extends `/${string}`
  ? ModuleLoaderData<PageOf<Mod>>
  : ModuleLoaderData<Mod>
type ModuleLoaderData<Mod> = Mod extends { loader: (...a: never[]) => infer T }
  ? Exclude<Awaited<T>, Answer>
  : undefined
/** The result of a route's (`ActionData<'/cart'>`) or route module's `action`, minus the answers it may return. */
export type ActionData<Mod> = Mod extends `/${string}`
  ? ModuleActionData<PageOf<Mod>>
  : ModuleActionData<Mod>
type ModuleActionData<Mod> = Mod extends {
  action: { readonly '~form'?: infer O extends FormState }
}
  ? FormOf<O>
  : Mod extends { action: (...a: never[]) => infer T }
    ? Exclude<Awaited<T>, Answer>
    : never
/** What an action made with `implement()` or `route()` gives the page (RFC 0019): the form's state or its data. */
type FormState = { readonly invalid: unknown } | { readonly value: unknown }
type FormOf<O> = O extends { readonly invalid: infer I }
  ? I
  : O extends { readonly value: infer V }
    ? Exclude<V, Answer>
    : never

/** `'/…'`: a route or layout id, not a data type. */
type IsId<R> = [R] extends [never] ? false : [R] extends [`/${string}`] ? true : false

/** A literal that names no route or layout: a typo, a deleted folder, or types not written yet. */
export interface UnknownRoute<R> {
  /** `fyrqo sync` writes the route types; check the spelling of the id. */
  'unknown route': R
  data: never
  params: never
  search: never
  url: URL
}

/** Options of a cookie set with `ctx.cookies.set`. */
export interface CookieOptions {
  /** Seconds until it expires. Without it (and `expires`), it lasts as long as the browser session. */
  maxAge?: number
  expires?: Date
  /** Default `/`. */
  path?: string
  domain?: string
  /** Default `true`. Browsers accept `Secure` cookies on `http://localhost` too. */
  secure?: boolean
  /** Default `true`: scripts can't read it. */
  httpOnly?: boolean
  /** Default `'lax'`. `'none'` needs `secure`. */
  sameSite?: 'strict' | 'lax' | 'none'
  partitioned?: boolean
  priority?: 'low' | 'medium' | 'high'
}

/** `ctx.cookies`: the request's cookies, and the ones the response sets. */
export interface Cookies {
  /** A cookie the request sent, decoded. */
  get(name: string): string | undefined
  /** Every cookie the request sent. */
  getAll(): Record<string, string>
  /** Sets a cookie on the response: `Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/` unless an option says otherwise. */
  set(name: string, value: string, options?: CookieOptions): void
  /** Expires a cookie in the browser. `path` and `domain` must be the ones it was set with. */
  delete(name: string, options?: Pick<CookieOptions, 'path' | 'domain'>): void
}

/**
 * What sessions hold, by key: extend it to type `ctx.session`, in a file with an `import` or `export {}`:
 * `declare module 'fyrqo/router' { interface SessionData { userId: string } }`. Other keys read as `unknown`.
 */
// biome-ignore lint/suspicious/noEmptyInterface: extended by apps through declaration merging
export interface SessionData {}

/** A session's values: the typed keys of `SessionData`, and any other key as `unknown`. */
export type SessionValues = SessionData & Record<string, unknown>

/** `ctx.session` (the `sessions()` plugin): data kept for a visitor in an encrypted, signed cookie. */
export interface Session {
  /** A random id for this session, new after `regenerate()`. For logs and audit, never as a secret. */
  readonly id: string
  /** True when the request brought no valid session. */
  readonly isNew: boolean
  get<K extends keyof SessionValues & string>(key: K): SessionValues[K] | undefined
  has(key: string): boolean
  /** Values must be JSON. */
  set<K extends keyof SessionValues & string>(key: K, value: SessionValues[K]): void
  delete(key: string): void
  /** A new id with the same data, and the sign-in time set: call it after sign-in (against session fixation). */
  regenerate(options?: {
    /** Whose session it is, up to 256 characters: `endSessions(ctx, owner)` ends all of theirs. A later call keeps it. */
    owner?: string
    /** Ends the owner's sessions on all other devices. This one stays: call it after a new password. */
    others?: 'end'
  }): Promise<void>
  /** Ends the session: its data is cleared and the cookie expired. `everywhere`: on all devices of its owner. */
  destroy(options?: { everywhere?: boolean }): void
  /** Seconds since the last `regenerate()` (the sign-in), for step-up checks; `undefined` if never. */
  authAge(): number | undefined
}

interface ContextBase<P, S, R = unknown> {
  request: Request
  /** The address that was asked for, with its language and its names. */
  url: URL
  /**
   * The path that routes and their rules are chosen by, the same for each address of a page: the source language's
   * names, no language prefix, no slash at the end. `/es/precios` and `/pricing` give `/pricing`. Escapes that a path
   * needs stay (`/caf%C3%A9`, `/a%2Fb`).
   */
  readonly path: string
  params: P
  /**
   * The query string parsed with the route module's `search` schema (`export const search =
   * s.object({…})`); `{}` without one (`url.searchParams` has everything).
   */
  search: S
  /** Host bindings from the adapter: Cloudflare `env`, Vercel context, and so on (typed by `fyrqo sync`). */
  platform: Platform
  /**
   * This request's id: the host's (`serve`'s `requestId`), else a valid `X-Request-Id`, else the trace id of
   * `traceparent`, else a new one. For logs and error reports; error pages show it.
   */
  requestId: string
  /**
   * Writes an audit event: who (`ctx.locals.user`), what, when, the request id and the address, plus `details`. It
   * goes to `audit` in `src/hooks.ts`, else it is one JSON line on standard output. Fyrqo writes its own:
   * `session.regenerated`, `session.destroyed`, `guard.denied`, `csrf.refused`, `rate.limited`.
   */
  audit: (event: string, details?: Record<string, unknown>) => void
  /** This request's CSP nonce (`security.cspNonce`): for the app's own scripts, `<script nonce={ctx.nonce}>`. */
  nonce?: string
  /**
   * The connection's TLS, as Fyrqo's server saw it: `peer` is the client certificate of a mutual-TLS connection
   * (`server.tls.clientCa`), verified against that CA; `undefined` without one, and on hosts that don't say.
   */
  tls: TlsInfo
  /**
   * Per-request storage shared by hooks, guards, loaders, actions and endpoints. Typed by `Locals` and by what the
   * `before` hooks that run for the route return (`{ locals: { user } }` types `ctx.locals.user`).
   */
  locals: RouteLocals<R>
  /** The route the request matched: `ctx.route.id` (`'/blog/[slug]'`). */
  route: RouteInfo<RouteIdOf<R>>
  /**
   * Runs `task` after the response has been sent, never delaying it (`ctx.defer(sendReceipt(order))`). The host
   * keeps the work alive (`waitUntil`); servers finish it before a graceful stop; a failure goes to `handleError`.
   */
  defer: (task: PromiseLike<unknown> | (() => unknown)) => void
  /** Sets a header of the response. `set-cookie` is added to the cookies set before it. */
  setHeader: (name: string, value: string) => void
  /** Key-value storage (`data.kv`, or `drivers.kv` in `src/hooks.ts`; in memory by default). The same on the Rust runtime. */
  kv: AppKv
  /** SQL database (`data.db`, or `drivers.db` in `src/hooks.ts`), typed as its driver. The same on the Rust runtime. */
  db: AppDatabase
  /** Files (`data.files`: R2 on Workers, a folder on servers; or `drivers.files`). */
  files: AppFiles
  /** More KV stores, by name (`data.kvs`, `drivers.kvs`): `ctx.kvs.cache`. */
  kvs: AppKvs
  /** More databases, by name (`data.dbs`, `drivers.dbs`): `ctx.dbs.analytics`. */
  dbs: AppDbs
  /**
   * Background jobs (`src/jobs/<name>.ts`): `ctx.jobs.send(name, payload)` queues a run that must happen, retried
   * with backoff, carrying this request's id. The same on both runtimes.
   */
  jobs: Jobs
  /**
   * The app's channels (`src/channels/<name>.ts`): `ctx.channels.orders.to(room).emit('status', data)` sends to a room,
   * `broadcast` to every connection, and `to(room).close(error(401))` ends the connections of a room. The same on both
   * runtimes.
   */
  channels: ServerChannels
  /** The request's locale (`i18n`, RFC 0007): from the URL, else the reader's choice. Without `i18n`, `lang`. */
  locale: Locale
  /** The request's cookies, and the ones the response sets. */
  cookies: Cookies
  /** The visitor's session, with the `sessions()` plugin. Without the plugin, using it throws. */
  session: Session
}

/**
 * What loaders, actions and endpoints receive. Name the route to type `params` and `search`:
 * `RequestContext<'/blog/[slug]'>`. `RequestContext<{ slug: string }>` (params only) and plain
 * `RequestContext` work too. What the installed plugins' `derive` adds is on it (`ctx.tenant`).
 */
export type RequestContext<R = Params> = OwnContext<R> & PluginValues

/** `RequestContext` without what plugins add. */
type OwnContext<R> =
  IsId<R> extends true
    ? R extends RouteId | LayoutId
      ? ContextBase<RouteParams<R>, SearchParams<R>, R>
      : ContextBase<never, never> & { 'unknown route': R }
    : AnyContext<R extends Params ? R : Params>

/**
 * The context of any route. An interface of its own, so TypeScript compares a route's context with it field by field:
 * two `ContextBase` of different routes are unrelated to it, whatever they hold, and `requireUser(ctx: RequestContext)`
 * would refuse a `RequestContext<'/account'>`.
 */
interface AnyContext<P> extends ContextBase<P, Record<string, unknown>> {}

export interface HeadData {
  title?: string
  description?: string
  /** Extra `<meta>` tags, e.g. `{ property: 'og:image', content: '...' }`. */
  meta?: Record<string, string>[]
  /** Extra `<link>` tags. */
  links?: Record<string, string>[]
}

/** Props of a page typed by hand: `PageProps<Data, Params>` (shared components, older code). */
export interface DataPageProps<D = unknown, P extends Params = Params> {
  data: D
  params: P
  url: URL
  /** Result of this page's `action` after a form POST. */
  form?: unknown
  /** The parsed `search` of the page (typed when you name the route: `PageProps<'/x'>`). */
  search?: Record<string, unknown>
}

interface PagePropsBase<R extends string> {
  /** What the page's `loader` returned. */
  data: LoaderData<PageOf<R>>
  params: RouteParams<R>
  url: URL
  /** Result of this page's `action` after a form POST (a returned `Response` is sent as is). */
  form?: ActionData<PageOf<R>>
}

/** Props of the page of route `R`, inferred from its module. */
export type RoutePageProps<R extends string> = PagePropsBase<R> &
  (PageOf<R> extends { search: infer S }
    ? {
        /** The query string parsed with the page's `search` schema. */
        search: SchemaTypes<S, 'output'>
      }
    : { search?: undefined })

/**
 * Props of a page. Name the route and everything is inferred from its module:
 * `PageProps<'/blog/[slug]'>` (`data` from the `loader`, `form` from the `action`, `params`,
 * `search`). `PageProps<Data>` types `data` by hand, for components outside `src/routes`.
 */
export type PageProps<R = unknown, P extends Params = Params> =
  IsId<R> extends true
    ? R extends PageId
      ? RoutePageProps<R>
      : UnknownRoute<R>
    : DataPageProps<R, P>

/** Props of a layout typed by hand: `LayoutProps<Data>`. */
export interface DataLayoutProps<D = unknown, P extends Params = Params>
  extends DataPageProps<D, P> {
  children: JSX.Element
}

/** Props of the layout `R`: its own loader's data and its folder's params. */
export interface RouteLayoutProps<R extends string> {
  /** What this layout's `loader` returned (each layout gets its own). */
  data: LoaderData<LayoutOf<R>>
  params: RouteParams<R>
  url: URL
  children: JSX.Element
}

/**
 * Props of a layout: `LayoutProps<'/blog'>` (the folder, route groups kept: `'/(app)'`) infers
 * `data` from the layout's `loader`. `LayoutProps<Data>` types it by hand.
 */
export type LayoutProps<R = unknown, P extends Params = Params> =
  IsId<R> extends true
    ? R extends LayoutId
      ? RouteLayoutProps<R>
      : UnknownRoute<R> & { children: JSX.Element }
    : DataLayoutProps<R, P>

/**
 * `ctx.locals`. Add what the app keeps there through declaration merging, in a file with an `import` or `export {}`:
 * `declare module 'fyrqo/router' { interface Locals { user?: User } }`.
 */
export interface Locals {
  [key: string]: unknown
}

/** `ctx.tls`: what the connection's TLS says of the client. */
export interface TlsInfo {
  readonly peer: TlsPeer | undefined
}

/** What `ctx.audit` writes, and what `audit` in `src/hooks.ts` gets. */
export interface AuditEvent {
  /** What happened: `order.refunded`, `session.destroyed`… */
  event: string
  /** When, as an ISO date. */
  at: string
  requestId: string
  /** The client's address, when known. */
  ip: string | null
  /** Who: `ctx.locals.user`'s `id` (or the value itself when it's a string or number), else `null`. */
  user: string | number | null
  details: Record<string, unknown>
  /** With `server.telemetry` on: the request's trace, to find the event from a trace and back. */
  traceId?: string
}

/**
 * `export const guard` in a page, layout or endpoint: runs before its loaders, actions and handlers (a layout's
 * covers every route below it, outermost first). `false` answers 403; a `redirect()`, an `error()` or any other
 * `Response`, thrown or returned, answers with that; anything else lets the request through. The `before` hooks of
 * `src/hooks.ts` and of the layouts outside it have run, so `ctx.locals` has what they returned; those of its own file
 * run after it.
 */
export type Guard = (ctx: RequestContext) => unknown

/** What a `before` hook returns: nothing to go on, a `Response` or `error()` to answer with, or `{ locals }` to add. */
export type BeforeResult = undefined | Answer | { locals: Partial<Locals> }

/**
 * What hooks get: a request past routing, so `ctx.route.id` is always set: a route's id, or a channel's path
 * (`'/_fyrqo/ch/chat'`) when the request opens a channel connection.
 */
export type HookRequestContext = PluginContext & PluginValues

// An interface with a `route` of its own: `RequestContext & { route: … }` pairs each route id with every other, which
// is too many for TypeScript in an app with hundreds of routes.
/**
 * What a plugin's hooks get (`definePlugin`): a routed request's context without what other plugins add, so a
 * plugin's types never depend on the app's list. Its own `derive` result is added to it.
 */
export interface PluginContext extends AnyContext<Params> {
  /** The route the request matched, or the channel it opens: `ctx.route.id` is always set. */
  route: RouteInfo<AnyRouteId | ChannelPath>
}

/**
 * A `before` hook (`export const before = [...]` in `src/hooks.ts`, a layout, a page, an endpoint or a channel):
 * runs after routing and the guards up to its own file's, before the handler. It goes on (returns nothing), answers (a `Response`,
 * `redirect(…)` or `error(…)`, thrown or returned) or adds to `ctx.locals` (returns `{ locals: { user } }`).
 */
export type Before = (
  ctx: HookRequestContext,
  // biome-ignore lint/suspicious/noConfusingVoidType: a hook that returns nothing goes on.
) => BeforeResult | void | Promise<BeforeResult | void>

/**
 * An `after` hook: gets the response (the handler's, a `before`'s or an error page) and may return another.
 * They run in the opposite order to the `before` hooks: the route's first, `src/hooks.ts`'s last.
 */
export type After = (input: {
  ctx: HookRequestContext
  response: Response
  // biome-ignore lint/suspicious/noConfusingVoidType: a hook that returns nothing keeps the response.
}) => Response | undefined | void | Promise<Response | undefined | void>

/** `export const rateLimit` in a page or endpoint: `limit` requests per `window` seconds, per `key`. */
export interface RateLimit {
  limit: number
  window: number
  /** `ip` (the default), `session` (`ctx.session.id`) or `global`. */
  key?: 'ip' | 'session' | 'global'
  /** How many bits of an IPv6 address are one client. Default 64, the network that a home or a server usually has. */
  ipv6Prefix?: number
}

/** `export const idempotent`: a repeated `Idempotency-Key` gets the first answer instead of running again. */
export interface Idempotent {
  /** Seconds the first answer is kept. Default one day. */
  ttl?: number
}

export interface PageModule {
  default: (props: DataPageProps<never>) => JSX.Element
  /**
   * Route rules for this page (RFC 0019 §7), and the plugins' keys (RFC 0031): over the config's and its layouts',
   * under a POST's action's own and what the handler sets.
   */
  rules?: Rules
  /** Limits requests to this page; past the limit, a 429 before anything runs. The same as `rules.rateLimit`. */
  rateLimit?: RateLimit
  /** The action runs once per `Idempotency-Key`: a repeat gets the first answer. */
  idempotent?: Idempotent
  /** Runs before the loaders and the action: `false` answers 403, a `redirect()` or `error()` answers with it. */
  guard?: Guard
  loader?: (ctx: RequestContext) => unknown
  action?: ((ctx: RequestContext) => unknown) & {
    /** An action made with `implement()` or `route()`: validates the post, invalid input being the form's state. */
    '~submit'?: (ctx: RequestContext) => Promise<FormState>
  }
  /** Run in order after the page's `guard`, before its loaders and action (RFC 0019 §6). */
  before?: readonly Before[]
  /** Run on the response, last first. */
  after?: readonly After[]
  head?: HeadData | ((ctx: RequestContext & { data: unknown }) => HeadData)
  /**
   * Render this page once, at build time, and serve the file (adapter-static prerenders every page): `true`, or
   * `{ entries }` with a dynamic route's params. With `revalidate`, the built copy is then refreshed on its schedule.
   */
  prerender?: Prerender
  /**
   * Keep a rendered copy and refresh it: seconds (`{ after }`), or `{ after, every, stale, tags }`.
   * `revalidatePath()` and `revalidateTag()` refresh it on demand.
   */
  revalidate?: Revalidate
  /**
   * `false`: render this page in the browser only (for code that needs `window`, canvas, maps,
   * browser-only libraries). The server still runs loaders and layouts, and sends `+loading`
   * (if any) in the page's place.
   */
  ssr?: boolean
  /** `Cache-Control` for the HTML response: a string, the directives as an object, or `false` (`no-store`). */
  cache?: CacheHeader
  /** The query string's schema (`s.object({…})`): parsed into `ctx.search` and `props.search`. */
  search?: unknown
}

/** Props of a `+error` or `+404` page. */
export interface ErrorProps<P extends Params = Params> {
  status: number
  /** Safe to show: the `error(status, message)` text, or a generic message for crashes. */
  message: string
  params: P
  url: URL
  /** The stack of an unexpected error. Dev server only. */
  stack?: string
  /** The request's id (`ctx.requestId`), so a visitor can quote it to support. */
  requestId?: string
}

export interface ErrorModule {
  default: (props: ErrorProps) => JSX.Element
  head?: HeadData | ((ctx: RequestContext & { data: ErrorProps }) => HeadData)
}

/** `+loading.tsx`: shown while a page in its folder loads (client navigation, streaming). */
export interface LoadingModule {
  default: () => JSX.Element
}

/** An error page plus the layouts that wrap it. */
export interface Boundary {
  page: ErrorModule
  layouts: LayoutModule[]
}

/** A folder's error pages, its own or the nearest above it: for the URLs in it that no route matches (deepest first). */
export interface Fallback {
  /** Its path under `src/routes`, as a route's `id`; `/` for the root. Without it, the one its pattern says. */
  id?: string
  pattern: string
  /** The files of the layouts around its own error page, outermost first (`RouteDef.layoutIds`). */
  layoutIds?: string[]
  error?: Boundary
  notFound?: Boundary
}

export interface LayoutModule {
  default: (props: DataLayoutProps<never>) => JSX.Element
  /** Route rules for every page and endpoint below this layout (RFC 0019 §7), and the plugins' keys (RFC 0031). */
  rules?: Rules
  /** Covers every page and endpoint below this layout, before their own guards. */
  guard?: Guard
  /** The API reference page's group for every endpoint below this layout (RFC 0031 §7). */
  docs?: RouteDocs
  loader?: (ctx: RequestContext) => unknown
  head?: PageModule['head']
  /** Run in order after the layout's `guard`, before what is below it (RFC 0019 §6). */
  before?: readonly Before[]
  /** Run on the response, last first. */
  after?: readonly After[]
}

/** An endpoint function: `EndpointHandler<'/api/users/[id]'>` types `ctx.params` and `ctx.search`. */
export type EndpointHandler<R = Params> = (ctx: RequestContext<R>) => Response | Promise<Response>

export interface EndpointModule {
  GET?: EndpointHandler
  POST?: EndpointHandler
  PUT?: EndpointHandler
  PATCH?: EndpointHandler
  DELETE?: EndpointHandler
  OPTIONS?: EndpointHandler
  /** Runs before every method's handler: `false` answers 403, a `redirect()` or `error()` answers with it. */
  guard?: Guard
  /** Run in order after the endpoint's `guard`, before its handlers (RFC 0019 §6). */
  before?: readonly Before[]
  /** Run on the response, last first. */
  after?: readonly After[]
  /**
   * Route rules for every method (RFC 0019 §7), and the plugins' keys (RFC 0031); one method's own go in its
   * `route({ rules })`.
   */
  rules?: Rules
  /** Limits requests to this endpoint; past the limit, a 429 before anything runs. The same as `rules.rateLimit`. */
  rateLimit?: RateLimit
  /** Unsafe methods run once per `Idempotency-Key`: a repeat gets the first answer. */
  idempotent?: Idempotent
  /** The query string's schema, parsed into `ctx.search`. */
  search?: unknown
  /** Write the `GET` answer to a file at build: `true`, or `{ entries }` with a dynamic route's params. */
  prerender?: Prerender
  /** Keep the `GET` answer and refresh it: seconds (`{ after }`), or `{ after, every, stale, tags }`. */
  revalidate?: Revalidate
  /** `Cache-Control` of the `GET` answer when its handler sets none: a string, an object, or `false`. */
  cache?: CacheHeader
  /** How the API reference page shows this file's operations (RFC 0031 §7). */
  docs?: RouteDocs
}

/** A route as compiled into the server bundle. */
export interface RouteDef {
  /** Path under `src/routes`, e.g. `blog/[slug]`. */
  id: string
  /** URL pattern, e.g. `/blog/[slug]`: the route's id (`ctx.route.id`, `href()`). */
  pattern: AnyRouteId
  page?: PageModule
  layouts: LayoutModule[]
  /** An endpoint alone: the layouts above it, which don't wrap it but whose `rules` and `docs` cover it. */
  ruleLayouts?: LayoutModule[]
  /**
   * Each layout's file under `src/routes` (of `ruleLayouts`, else `layouts`), without its extension
   * (`admin/+layout`): where its rules and `docs` come from.
   */
  layoutIds?: string[]
  endpoint?: EndpointModule
  /** Nearest `+error` at or above the route. */
  error?: Boundary
  /** Nearest `+404` at or above the route. */
  notFound?: Boundary
  /** Nearest `+loading` at or above the route. */
  loading?: LoadingModule
}
