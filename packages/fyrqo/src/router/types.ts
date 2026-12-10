/** Shapes of route modules under `src/routes`. */
import type { JSX } from '@fyrqo/core'
import type { Database, FileStore, KvStore } from '@fyrqo/data'

export type Params = Record<string, string>

/**
 * What the host passes with each request: Cloudflare's `env`, `ctx` and `cf`, and so on. Empty
 * here; `fyrqo sync` fills it in for the configured adapter (`.fyrqo/types/cloudflare.d.ts`), so
 * `ctx.platform.env.DB` is typed without a cast.
 */
// biome-ignore lint/suspicious/noEmptyInterface: augmented by generated declarations.
export interface Platform {}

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

type SearchSchema<R> =
  PageOf<R> extends { search: infer S }
    ? S
    : EndpointOf<R> extends { search: infer S }
      ? S
      : undefined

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

/** Loader data of a route module: what its `loader` resolves to, `undefined` without one. */
export type LoaderData<Mod> = Mod extends { loader: (...a: never[]) => infer T }
  ? Awaited<T>
  : undefined
/** The result of a route module's `action`, minus the `Response`s it may return. */
export type ActionData<Mod> = Mod extends { action: (...a: never[]) => infer T }
  ? Exclude<Awaited<T>, Response>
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

interface ContextBase<P, S> {
  request: Request
  url: URL
  params: P
  /**
   * The query string parsed with the route module's `search` schema (`export const search =
   * s.object({…})`); `{}` without one (`url.searchParams` has everything).
   */
  search: S
  /** Host bindings from the adapter: Cloudflare `env`, Vercel context, and so on (typed by `fyrqo sync`). */
  platform: Platform
  /** Per-request storage shared by loaders, actions and endpoints. */
  locals: Record<string, unknown>
  /** Adds a header to the response. */
  setHeader: (name: string, value: string) => void
  /** Key-value storage (`data.kv`; in memory by default). The same on the Rust runtime. */
  kv: KvStore
  /** SQL database (`data.db`). The same on the Rust runtime. */
  db: Database
  /** Files (`data.files`: R2 on Workers, a folder on servers). */
  files: FileStore
  /** The request's locale (`i18n`, RFC 0007): from the URL, else the reader's choice. Without `i18n`, `lang`. */
  locale: Locale
}

/**
 * What loaders, actions and endpoints receive. Name the route to type `params` and `search`:
 * `RequestContext<'/blog/[slug]'>`. `RequestContext<{ slug: string }>` (params only) and plain
 * `RequestContext` work too.
 */
export type RequestContext<R = Params> =
  IsId<R> extends true
    ? R extends RouteId | LayoutId
      ? ContextBase<RouteParams<R>, SearchParams<R>>
      : ContextBase<never, never> & { 'unknown route': R }
    : ContextBase<R extends Params ? R : Params, Record<string, unknown>>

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

export interface PageModule {
  default: (props: DataPageProps<never>) => JSX.Element
  loader?: (ctx: RequestContext) => unknown
  action?: (ctx: RequestContext) => unknown
  head?: HeadData | ((ctx: RequestContext & { data: unknown }) => HeadData)
  /**
   * Render this page once, at build time, and serve the file (adapter-static prerenders every
   * page). Use for pages that are the same for everyone until the next deploy.
   */
  prerender?: boolean
  /** Params to prerender for a dynamic route. */
  entries?: () => Params[] | Promise<Params[]>
  /**
   * Incremental regeneration: serve a cached copy, and render a fresh one in the background
   * once it's older than this many seconds. `revalidatePath()` refreshes it on demand.
   */
  revalidate?: number
  /**
   * `false`: render this page in the browser only (for code that needs `window`, canvas, maps,
   * browser-only libraries). The server still runs loaders and layouts, and sends `+loading`
   * (if any) in the page's place.
   */
  ssr?: boolean
  /** `Cache-Control` for the HTML response. */
  cache?: string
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

/** Error pages for URLs that match no route, chosen by URL prefix (deepest first). */
export interface Fallback {
  pattern: string
  error?: Boundary
  notFound?: Boundary
}

export interface LayoutModule {
  default: (props: DataLayoutProps<never>) => JSX.Element
  loader?: (ctx: RequestContext) => unknown
  head?: PageModule['head']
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
  /** The query string's schema, parsed into `ctx.search`. */
  search?: unknown
}

/** A route as compiled into the server bundle. */
export interface RouteDef {
  /** Path under `src/routes`, e.g. `blog/[slug]`. */
  id: string
  /** URL pattern, e.g. `/blog/[slug]`. */
  pattern: string
  page?: PageModule
  layouts: LayoutModule[]
  endpoint?: EndpointModule
  /** Nearest `+error` at or above the route. */
  error?: Boundary
  /** Nearest `+404` at or above the route. */
  notFound?: Boundary
  /** Nearest `+loading` at or above the route. */
  loading?: LoadingModule
}
