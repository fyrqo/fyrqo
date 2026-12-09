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

export interface RequestContext<P extends Params = Params> {
  request: Request
  url: URL
  params: P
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
}

export interface HeadData {
  title?: string
  description?: string
  /** Extra `<meta>` tags, e.g. `{ property: 'og:image', content: '...' }`. */
  meta?: Record<string, string>[]
  /** Extra `<link>` tags. */
  links?: Record<string, string>[]
}

export interface PageProps<D = unknown, P extends Params = Params> {
  data: D
  params: P
  url: URL
  /** Result of this page's `action` after a form POST. */
  form?: unknown
}

export interface LayoutProps<D = unknown, P extends Params = Params> extends PageProps<D, P> {
  children: JSX.Element
}

export interface PageModule {
  default: (props: PageProps<never>) => JSX.Element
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
  default: (props: LayoutProps<never>) => JSX.Element
  loader?: (ctx: RequestContext) => unknown
  head?: PageModule['head']
}

export type EndpointHandler = (ctx: RequestContext) => Response | Promise<Response>

export interface EndpointModule {
  GET?: EndpointHandler
  POST?: EndpointHandler
  PUT?: EndpointHandler
  PATCH?: EndpointHandler
  DELETE?: EndpointHandler
  OPTIONS?: EndpointHandler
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
