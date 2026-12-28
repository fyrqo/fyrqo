/** The context of a request, for the server's handler and for a route in JavaScript beside a Rust server. */
import { readLate } from '#config/read-late'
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

type Late = Pick<HookContext, 'url' | 'path' | 'platform' | 'cookies' | 'requestId'>
/** Made when used: routing goes by the path alone. */
const withLate = readLate<ContextParts, Late>(
  {
    url: (of) => of.url,
    path: (of) => of.path(),
    // Whatever the host passed (or nothing); its shape is the generated `Platform`.
    platform: (of) => hostPlatform(of.shownPlatform),
    cookies: (of) => of.cookies(),
    requestId: (of) => of.requestId(),
  },
  {
    url(of, url) {
      of.url = url
    },
    platform(of, platform) {
      of.shownPlatform = platform
    },
  },
)
/** A request that never touches its session makes none, and the same goes for `ctx.jobs`. */
const withSession = readLate<() => Session, { session: Session }>({ session: (made) => made() })
const withJobs = readLate<() => Jobs, { jobs: Jobs }>({ jobs: (made) => made() })

/** `ctx` before its route is known. */
export function requestContext(
  of: ContextParts,
  stores: ContextStores,
  channels: ServerChannels,
): HookContext {
  const ctx = withLate(
    {
      request: of.request,
      tls: platformTls(of.platform),
      locals: of.locals,
      route: NO_ROUTE,
      audit: (event: string, details?: Record<string, unknown>) => of.audit(event, details),
      defer: (task: Parameters<HookContext['defer']>[0]) => of.defer(task),
      setHeader: headerSetter(of.headers),
      kv: stores.kv,
      db: stores.db,
      files: stores.files,
      kvs: stores.kvs,
      dbs: stores.dbs,
      channels,
      locale: of.locale as Locale,
      session: noSession,
      jobs: noJobs,
    },
    of,
  )
  const { session, jobs } = of
  if (session) withSession(ctx, session)
  if (jobs) withJobs(ctx, jobs)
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
