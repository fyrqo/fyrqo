/** The context of a request, for the server's handler and for a route in JavaScript beside a Rust server. */
import type { Jobs } from '#jobs'
import type { ServerChannels } from '#realtime/senders'
import {
  type ContextStores,
  type Cookies,
  hostPlatform,
  type Locale,
  type Params,
  type RouteInfo,
  type Session,
} from '#router'
import type { HookContext } from './app-types.ts'
import { headerSetter } from './cookies.ts'
import { noJobs } from './jobs.ts'
import { platformTls } from './platform.ts'
import { noSession } from './session.ts'

/** `ctx.route` where no route matched. */
export const NO_ROUTE: RouteInfo = Object.freeze({ id: null })

/** What a context is made of. The functions are asked when the app reads the field. */
export interface ContextParts {
  readonly request: Request
  /** Asked when the app reads it, and set when the app sets it. */
  url: URL
  path: () => string
  platform: unknown
  /** The same for the app: made when it reads it, and set when it sets it. */
  shownPlatform: unknown
  locals: HookContext['locals']
  audit: HookContext['audit']
  defer: HookContext['defer']
  /** Where `ctx.setHeader` writes. */
  headers: Pick<Headers, 'append' | 'set'>
  locale: string
  cookies: () => Cookies
  /** None in an app without sessions, and without jobs: its contexts all have the same. */
  session?: (() => Session) | undefined
  requestId: () => string
  jobs?: (() => Jobs) | undefined
}

/** `ctx` before its route is known. */
export function requestContext(
  of: ContextParts,
  stores: ContextStores,
  channels: ServerChannels,
): HookContext {
  const ctx: HookContext = {
    request: of.request,
    // Made when used, like the parts below: routing goes by the path alone.
    get url() {
      return of.url
    },
    set url(url) {
      of.url = url
    },
    get path() {
      return of.path()
    },
    // Whatever the host passed (or nothing); its shape is the generated `Platform`.
    get platform() {
      return hostPlatform(of.shownPlatform)
    },
    set platform(platform) {
      of.shownPlatform = platform
    },
    tls: platformTls(of.platform),
    locals: of.locals,
    route: NO_ROUTE,
    audit: (event, details) => of.audit(event, details),
    defer: (task) => of.defer(task),
    setHeader: headerSetter(of.headers),
    kv: stores.kv,
    db: stores.db,
    files: stores.files,
    kvs: stores.kvs,
    dbs: stores.dbs,
    channels,
    locale: of.locale as Locale,
    get cookies() {
      return of.cookies()
    },
    session: noSession,
    get requestId() {
      return of.requestId()
    },
    jobs: noJobs,
  }
  // Read when used: a request that never touches its session makes none.
  const { session, jobs } = of
  if (session)
    Object.defineProperty(ctx, 'session', { configurable: true, enumerable: true, get: session })
  if (jobs) Object.defineProperty(ctx, 'jobs', { configurable: true, enumerable: true, get: jobs })
  return ctx
}

/** The context of a request, once its route is known: the same object, as a copy would read every getter on it. */
export function withRoute<R extends RouteInfo>(
  ctx: HookContext,
  params: Params,
  route: R,
): Omit<HookContext, 'route'> & { params: Params; search: Record<string, unknown>; route: R }
export function withRoute(
  ctx: HookContext & { params?: Params; search?: Record<string, unknown> },
  params: Params,
  route: RouteInfo,
): object {
  ctx.params = params
  ctx.search = {}
  ctx.route = route
  return ctx
}
