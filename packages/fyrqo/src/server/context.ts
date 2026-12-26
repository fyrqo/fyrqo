/** The context of a request, for the server's handler and for a route in JavaScript beside a Rust server. */
import type { Jobs } from '#jobs'
import type { ServerChannels } from '#realtime/senders'
import {
  type ContextStores,
  type Cookies,
  hostPlatform,
  type Locale,
  type RouteInfo,
  type Session,
} from '#router'
import type { HookContext } from './app-types.ts'
import { headerSetter } from './cookies.ts'
import { platformTls } from './platform.ts'

/** `ctx.route` where no route matched. */
export const NO_ROUTE: RouteInfo = Object.freeze({ id: null })

/** What a context is made of. The functions are asked when the app reads the field. */
export interface ContextParts {
  request: Request
  url: URL
  path: () => string
  platform: unknown
  locals: HookContext['locals']
  audit: HookContext['audit']
  defer: HookContext['defer']
  /** Where `ctx.setHeader` writes. */
  headers: Pick<Headers, 'append' | 'set'>
  stores: ContextStores
  channels: ServerChannels
  locale: string
  cookies: () => Cookies
  session: () => Session
  requestId: () => string
  jobs: () => Jobs
}

/** `ctx` before its route is known. */
export function requestContext(of: ContextParts): HookContext {
  return {
    request: of.request,
    url: of.url,
    get path() {
      return of.path()
    },
    // Whatever the host passed (or nothing); its shape is the generated `Platform`.
    platform: hostPlatform(of.platform),
    tls: platformTls(of.platform),
    locals: of.locals,
    route: NO_ROUTE,
    audit: of.audit,
    defer: of.defer,
    setHeader: headerSetter(of.headers),
    kv: of.stores.kv,
    db: of.stores.db,
    files: of.stores.files,
    kvs: of.stores.kvs,
    dbs: of.stores.dbs,
    channels: of.channels,
    locale: of.locale as Locale,
    get cookies() {
      return of.cookies()
    },
    // Read when used: a request that never touches its session makes none.
    get session() {
      return of.session()
    },
    get requestId() {
      return of.requestId()
    },
    get jobs() {
      return of.jobs()
    },
  }
}
