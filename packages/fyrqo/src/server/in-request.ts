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

/** A request to `app`, and the status of its answer once there is one. */
export interface Asked {
  app: App
  ctx: HookContext
  status: number
  /** Its `handleError` is at work, or something that it has left behind. */
  telling?: boolean
}

/**
 * The scope of a request: one instance of each store for its hooks, guards, loaders, actions, endpoints and renders, and
 * the session's part when there is one. Its map is made when something looks into it: most endpoints use no store.
 */
class RequestScope implements Scope {
  readonly at: Asked
  readonly visit: Visit
  /** The map, once something has looked into it. */
  used: Scope['data'] | undefined
  /** What `session`-scoped stores do before the session is written. */
  readonly ends = new Set<() => void>()
  constructor(at: Asked, visit: Visit) {
    this.at = at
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
      localeState(this.at.app, { locale, request, platform: hostPlatform(platform), url }),
    )
    data.set(STORES_KEY, new Map())
    data.set(WAIT_UNTIL_KEY, (task: Promise<unknown>) => waitUntil(platform, task))
    if (loaded) {
      // The loaded session, not the session: a `session` store reads it, so that a request without one makes none.
      data.set(SESSION_KEY, loaded)
      data.set(END_KEY, this.ends)
    }
    return data
  }

  /** The same scope while `handleError` is at work. */
  telling(): RequestScope {
    const own = new RequestScope({ ...this.at, telling: true }, this.visit)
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
export function askedOf(app: App): Asked | undefined {
  const at = current()?.at
  return at?.app === app ? at : undefined
}

/** Whether `handleError` is at work. An error of its own is not for it: it would have the same one again, for good. */
export const isTelling = (): boolean => current()?.at.telling === true

/** Runs `handleError`: `isTelling()` in it, and in all that it starts. */
export function telling<T>(hook: () => T): T {
  const scope = current()
  return scope ? runInRequest(scope.telling(), hook) : hook()
}

/**
 * Runs a request's answer in its scope. Waits for the deferred work past `app.deferMaxTasks`, then writes the session.
 * When that fails, the answer is an error's, with none of the headers of the first: they may say that somebody signed in.
 */
export function inRequest(
  at: Asked,
  visit: Visit,
  answer: () => Maybe<Response>,
  failed: (e: unknown, sent: Headers) => Maybe<Response>,
): Maybe<Response> {
  const scope = new RequestScope(at, visit)
  return whenHere(runInRequest(scope, answer), (response) => {
    if (scope.used) endRequest(scope.used, response, visit.deferred)
    const written = (): Maybe<Response> => withSession(scope, visit.loaded, response, failed)
    return visit.waitFor ? Promise.allSettled(visit.waitFor).then(written) : written()
  })
}

/** Writes the session, if the request has one that changed: the answer with its cookie. */
function withSession(
  scope: RequestScope,
  loaded: LoadedSession | undefined,
  response: Response,
  failed: (e: unknown, sent: Headers) => Maybe<Response>,
): Maybe<Response> {
  if (!loaded) return response
  return unlessFailed(
    () => {
      // Before the session is written: `session`-scoped stores save into it.
      for (const end of scope.ends) end()
      return whenHere(loaded.commit(), (cookie) =>
        cookie ? withCookie(response, cookie) : response,
      )
    },
    (e) => {
      // Nobody reads that answer: what writes it can stop.
      void response.body?.cancel().catch(() => {})
      return runInRequest(scope, () => failed(e, new Headers()))
    },
  )
}
