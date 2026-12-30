/** A request's scope: what everything that works for it shares, and whose error it is that nobody caught there. */
import { END_KEY, I18N_KEY, SESSION_KEY, STORES_KEY, URL_KEY, WAIT_UNTIL_KEY } from '#config/keys'
import { type Maybe, unlessFailed, whenHere } from '#config/maybe'
import type { Scope } from '#core'
import { hostPlatform } from '#router'
import { reportsOf } from '#router/codecs'
import type { App, HookContext } from './app-types.ts'
import { waitUntil } from './cache.ts'
import { localeState } from './i18n.ts'
import { endRequest } from './request-end.ts'
import { withCookie } from './responses.ts'
import { requestScope, runInRequest } from './runtime.ts'
import type { LoadedSession } from './session.ts'
import type { Visit } from './visit.ts'

/**
 * The scope of a request: one instance of each store for its hooks, guards, loaders, actions, endpoints and renders, and
 * the session's part when there is one. Its map is made when something looks into it: most endpoints use no store.
 */
export class RequestScope implements Scope {
  readonly app: App
  readonly ctx: HookContext
  readonly visit: Visit
  /** The status of its answer once there is one. */
  status = 200
  /** The request's `handleError` is at work, or something that it has left behind. */
  telling = false
  /** The map, once something has looked into it. */
  used: Scope['data'] | undefined
  /** What `session`-scoped stores do before the session is written. */
  ends: Set<() => void> | undefined
  constructor(app: App, ctx: HookContext, visit: Visit) {
    this.app = app
    this.ctx = ctx
    this.visit = visit
  }

  get data(): Scope['data'] {
    this.used ??= this.start()
    return this.used
  }

  private start(): Scope['data'] {
    const { ownUrl, request, platform, locale, loaded } = this.visit
    const data = new Map<unknown, unknown>()
    data.set(URL_KEY, ownUrl)
    // As the request came, whatever a hook has made of `ctx.url` since.
    const url = { protocol: request.url.slice(0, request.url.indexOf(':') + 1) }
    data.set(
      I18N_KEY,
      localeState(this.app, { locale, request, platform: hostPlatform(platform), url }),
    )
    data.set(STORES_KEY, new Map())
    data.set(WAIT_UNTIL_KEY, (task: Promise<unknown>) => waitUntil(platform, task))
    if (loaded) {
      // The loaded session, not the session: a `session` store reads it, so that a request without one makes none.
      data.set(SESSION_KEY, loaded)
      this.ends = new Set()
      data.set(END_KEY, this.ends)
    }
    return data
  }

  /** The same scope while `handleError` is at work. */
  toTell(): RequestScope {
    const own = new RequestScope(this.app, this.ctx, this.visit)
    own.status = this.status
    own.telling = true
    own.used = this.data
    return own
  }
}

/** The request that the code at work belongs to. */
const current = (): RequestScope | undefined => {
  const scope = requestScope()
  return scope instanceof RequestScope ? scope : undefined
}

reportsOf((request) => {
  const visit = current()?.visit
  if (visit?.routed?.request !== request) return undefined
  return (error, where) => visit.transportFailed(error, where)
})

/** The request to `app` that the code at work belongs to: an error that reaches the server finds its own. */
export function askedOf(app: App): Pick<RequestScope, 'ctx' | 'status'> | undefined {
  const at = current()
  return at?.app === app ? at : undefined
}

/** Whether `handleError` is at work. An error of its own is not for it: it would have the same one again, for good. */
/** Changes the session as the action of the page did in the server in front, which has told the log of it. */
export async function asBefore(change: () => Promise<void>): Promise<void> {
  const visit = current()?.visit
  if (visit) visit.toldBefore = true
  await change()
  if (visit) visit.toldBefore = false
}
export const isTelling = (): boolean => current()?.telling === true

/** Runs `handleError`: `isTelling()` in it, and in all that it starts. */
export function telling<T>(hook: () => T): T {
  const scope = current()
  return scope ? runInRequest(scope.toTell(), hook) : hook()
}

/**
 * Runs a request's answer in its scope. Waits for the deferred work past `app.deferMaxTasks`, then writes the session.
 * When that fails, the answer is an error's, with none of the headers of the first: they may say that somebody signed in.
 */
export function inRequest(
  app: App,
  ctx: HookContext,
  visit: Visit,
  answer: (scope: RequestScope) => Maybe<Response>,
  failed: Failed,
): Maybe<Response> {
  const scope = new RequestScope(app, ctx, visit)
  return whenHere(runInRequest(scope, answer), ended, scope, failed)
}

/** The answer to a request of `ctx` that failed, with the headers `sent`. */
type Failed = (visit: Visit, ctx: HookContext, e: unknown, sent: Headers) => Maybe<Response>

function ended(response: Response, scope: RequestScope, failed: Failed): Maybe<Response> {
  const { used, visit } = scope
  if (used) endRequest(used, response, visit.deferred)
  return visit.waitFor
    ? afterWork(visit.waitFor, response, scope, failed)
    : written(response, scope, failed)
}
const afterWork = async (
  work: readonly Promise<unknown>[],
  response: Response,
  scope: RequestScope,
  failed: Failed,
): Promise<Response> => {
  await Promise.allSettled(work)
  return written(response, scope, failed)
}

function written(response: Response, scope: RequestScope, failed: Failed): Maybe<Response> {
  const { loaded } = scope.visit
  return loaded
    ? whenHere(withSession(scope, loaded, response, failed), withStatus, scope)
    : withStatus(response, scope)
}
const withStatus = (response: Response, scope: RequestScope): Response => {
  scope.status = response.status
  return response
}

/** Writes the session, if the request has one that changed: the answer with its cookie. */
function withSession(
  scope: RequestScope,
  loaded: LoadedSession,
  response: Response,
  failed: Failed,
): Maybe<Response> {
  return unlessFailed(
    () => {
      // Before the session is written: `session`-scoped stores save into it.
      for (const end of scope.ends ?? []) end()
      return whenHere(loaded.commit(), (cookie) =>
        cookie ? withCookie(response, cookie) : response,
      )
    },
    (e) => {
      // Nobody reads that answer: what writes it can stop.
      void response.body?.cancel().catch(() => {})
      return runInRequest(scope, ({ visit, ctx }) => failed(visit, ctx, e, new Headers()))
    },
  )
}
