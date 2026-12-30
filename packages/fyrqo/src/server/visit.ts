/**
 * One request on its way through the handler: what its context is made of, and what the last steps of its answer need to
 * know. A part that few requests need (the address as a `URL`, the cookies, an id, the headers set for the answer) is
 * made when it is first asked for.
 */
import { plainPath } from '#config/address'
import { LANG } from '#config/defaults'
import { isLeft } from '#config/left'
import { normalizedPath, type TrailingSlash, trailingSlash } from '#config/paths'
import type { Jobs, JobsHost } from '#jobs'
import type * as Router from '#router'
import type { HookRequestContext } from '#router'
import { requestLocals } from '#router'
import { unlessError } from '#router/answers'
import type * as Spec from '#spec'
import type { HookContext } from './app-types.ts'
import { waitUntil } from './cache.ts'
import { createCookies } from './cookies.ts'
import type { I18nRuntime } from './i18n.ts'
import { envReader } from './jobs.ts'
import { platformForApp } from './platform.ts'
import { clientAddress, requestIdOf, type requestObservers } from './request-context.ts'
import { withHeaders } from './responses.ts'
import type { LoadedSession } from './session.ts'

export type Resolution = ReturnType<I18nRuntime['resolveLocale']>

/** What a handler has for all its requests. */
export interface VisitHost {
  writeAudit: ReturnType<typeof requestObservers>['writeAudit']
  report: ReturnType<typeof requestObservers>['report']
  jobs: JobsHost | undefined
  slashes: TrailingSlash
  /** How much deferred work may run beside the answers; past it, an answer waits for its own. */
  deferMax: number
  /** The deferred work that runs now. */
  pending: number
  lang: string | undefined
}

/** The headers that hooks and handlers set for an answer. Most set none, and then there are none. */
export class HeadersToSet {
  private made: Headers | undefined
  has(name: string): boolean {
    return this.made?.has(name) ?? false
  }
  set(name: string, value: string): void {
    this.all.set(name, value)
  }
  append(name: string, value: string): void {
    this.all.append(name, value)
  }
  /** As `Headers`, for what copies them. */
  get all(): Headers {
    this.made ??= new Headers()
    return this.made
  }
  /** `response` with them. */
  onto(response: Response): Response {
    return this.made ? withHeaders(response, this.made) : response
  }
}

/** What a request was answered by: its rules, which decide about its headers and CORS, last of all. */
export interface AnsweredBy {
  rules: Spec.RouteRules
  headers: readonly Spec.HeaderRule[]
}

/** Tells `handleError` and the log what a transport (an event stream, an RPC) of the route could not do. */
export const transportFailed = (
  report: VisitHost['report'],
  ctx: HookContext,
  error: unknown,
  where: 'request' | 'stream',
): void =>
  report(error, ctx, where, 500, where === 'stream' ? 'Event stream failed' : 'RPC handler failed')

export class Visit {
  readonly request: Request
  readonly platform: unknown
  readonly headers = new HeadersToSet()
  readonly locals: Router.RouteLocals = requestLocals()
  /** The path of the request, a spelling of it that routes know. */
  readonly pathname: string
  /** Where `app.trailingSlash` sends the request instead, its query left out. */
  readonly slashRedirect: string | undefined
  /** The path that header rules and error pages go by, where it may differ from the address's. */
  resolved: string | undefined
  /** Routes see another path than the request has: the one without its slash. */
  readonly slashed: boolean
  /** The request's locale, in an app with languages. */
  loc: Resolution | undefined
  loaded: LoadedSession | undefined
  /** The answer is made from a cookie that the visitor sent. */
  fromCookie = false
  /** The request ended the visitor's session, or gave it a new id. */
  otherSession = false
  /** The server in front has run the action, and told the log what that did to the session. */
  toldBefore = false
  answeredBy: AnsweredBy | undefined
  /** The path of the version that answers, when `api.version` picked it: header rules match it too. */
  versionedPath: string | undefined
  /** Work the app put off until after the answer. */
  deferred: Promise<unknown>[] | undefined
  /** The part of it that the answer waits for. */
  waitFor: Promise<unknown>[] | undefined
  /** The context made of this visit: what reports an error of its deferred work. */
  ctx: HookContext | undefined
  /** The context its route got: what a transport of the route reports with. */
  routed: HookRequestContext | undefined
  private readonly host: VisitHost
  private address: URL | undefined
  /** What the app put in place of `ctx.url`. */
  private replaced: URL | undefined
  /** `ctx.platform`, once something has asked for it. */
  private shown: unknown
  private jar: Router.Cookies | undefined
  private id: string | undefined

  constructor(host: VisitHost, request: Request, platform: unknown) {
    this.host = host
    this.request = request
    this.platform = platform
    let path = plainPath(request.url)
    if (path === undefined) {
      this.address = new URL(request.url)
      path = this.address.pathname
      if (path.includes('%')) {
        this.address.pathname = normalizedPath(path)
        path = this.address.pathname
      }
    }
    // `app.trailingSlash`: a 308 to the other form, or (`always`, `ignore`) routes see the path without its slash.
    const slash = trailingSlash(path, host.slashes)
    this.slashRedirect = slash && 'redirect' in slash ? slash.redirect : undefined
    this.slashed = slash !== null && 'path' in slash
    if (slash && 'path' in slash) {
      if (this.address) this.address.pathname = slash.path
      path = this.address?.pathname ?? slash.path
    }
    this.pathname = path
  }

  /** The request's address as `URL`, the same one for all who ask. */
  get ownUrl(): URL {
    if (!this.address) {
      this.address = new URL(this.request.url)
      if (this.slashed) this.address.pathname = this.pathname
    }
    return this.address
  }
  get url(): URL {
    return this.replaced ?? this.ownUrl
  }
  set url(value: URL) {
    this.replaced = value
  }

  get shownPlatform(): unknown {
    this.shown ??= platformForApp(this.platform)
    return this.shown
  }
  set shownPlatform(platform: unknown) {
    this.shown = platform
  }
  /** The platform that the request goes on with: the host's, unless a hook has put another one in its place. */
  get platformNow(): unknown {
    return this.shown ?? this.platform
  }

  /** `ctx.path`: the path without its locale, of the address as it is now. */
  path(): string {
    return this.loc?.path ?? (this.replaced ?? this.address)?.pathname ?? this.pathname
  }
  get locale(): string {
    // A configured locale (resolution only returns those), or the app's `lang`.
    return this.loc?.locale ?? this.host.lang ?? LANG
  }
  /** Drawn when read (a log, an audit event, an error page): most requests are none of those. */
  requestId(): string {
    this.id ??= requestIdOf(this.request, this.platform)
    return this.id
  }
  cookies(): Router.Cookies {
    this.jar ??= createCookies(this.request, this.headers, () => {
      this.fromCookie = true
    })
    return this.jar
  }
  /** `ctx.session`; `undefined` in an app without sessions. */
  get session(): (() => Router.Session) | undefined {
    const { loaded } = this
    return loaded && (() => loaded.session)
  }
  /** `ctx.jobs`; `undefined` in an app without jobs, whose requests all have the same. */
  get jobs(): (() => Jobs) | undefined {
    const { jobs } = this.host
    return jobs && (() => jobs.client(this.platform, this.requestId()))
  }
  audit(event: string, details: Record<string, unknown> = {}): void {
    this.host.writeAudit(event, details, this.requestId(), this.ip(), this.locals, this.platform)
  }
  /** The visitor's address for the audit log, which misses no event because its client has left. */
  private ip(): string | null {
    try {
      return clientAddress(this.request, this.platform) ?? null
    } catch (e) {
      if (isLeft(e)) return null
      throw e
    }
  }
  defer(task: PromiseLike<unknown> | (() => unknown)): void {
    const { host } = this
    const run = Promise.resolve()
      .then(async () => unlessError(await (typeof task === 'function' ? task() : task)))
      .catch((e) => {
        if (this.ctx) host.report(e, this.ctx, 'background', 200, 'deferred work failed')
      })
      .finally(() => {
        host.pending--
      })
    this.deferred ??= []
    this.deferred.push(run)
    if (++host.pending > host.deferMax) {
      this.waitFor ??= []
      this.waitFor.push(run)
    }
    waitUntil(this.platform, run)
  }
  /** What a transport of the route could not do. */
  transportFailed(error: unknown, where: 'request' | 'stream'): void {
    if (this.routed) transportFailed(this.host.report, this.routed, error, where)
  }
  /** The answer to a host's (or an outside scheduler's) cron tick, when the app has jobs and the secret is set. */
  cron(): Response | Promise<Response> | undefined {
    return this.host.jobs?.cron(this.request, this.platform, envReader(this.platform))
  }
}
