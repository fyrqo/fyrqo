/** The context of a request, for the server's handler and for a route in JavaScript beside a Rust server. */
import { readLate } from '#config/read-late'
import type { Jobs } from '#jobs'
import type { ServerChannels } from '#realtime/senders'
import type { ContextStores, Locale, Params, RouteInfo, Session } from '#router'
import type { HookContext } from './app-types.ts'
import { type ContextParts, withLate } from './context-parts.ts'
import { headerSetter } from './cookies.ts'
import { noJobs } from './jobs.ts'
import { platformTls } from './platform.ts'
import { noSession } from './session.ts'

/** `ctx.route` where no route matched. */
export const NO_ROUTE: RouteInfo = Object.freeze({ id: null })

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
