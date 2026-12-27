/** A request's scope: what everything that works for it shares, and whose error it is that nobody caught there. */
import { END_KEY, I18N_KEY, SESSION_KEY, STORES_KEY, URL_KEY, WAIT_UNTIL_KEY } from '#config/keys'
import type { App, HookContext } from './app-types.ts'
import { waitUntil } from './cache.ts'
import { localeState } from './i18n.ts'
import { endRequest } from './request-end.ts'
import { withCookie } from './responses.ts'
import { requestScope, runInRequest } from './runtime.ts'
import type { LoadedSession } from './session.ts'

/** A request to `app`, and the status of its answer once there is one. */
export interface Asked {
  app: App
  ctx: HookContext
  status: number
  /** Its `handleError` is at work, or something that it has left behind. */
  telling?: boolean
}

const asked = new WeakMap<object, Asked>()

/** The request that the code at work belongs to. */
const current = (): Asked | undefined => {
  const scope = requestScope()
  return scope && asked.get(scope)
}

/** The request to `app` that the code at work belongs to: an error that reaches the server finds its own. */
export function askedOf(app: App): Asked | undefined {
  const at = current()
  return at?.app === app ? at : undefined
}

/** Whether `handleError` is at work. An error of its own is not for it: it would have the same one again, for good. */
export const isTelling = (): boolean => current()?.telling === true

/** Runs `handleError`: `isTelling()` in it, and in all that it starts. */
export function telling<T>(hook: () => T): T {
  const at = current()
  const scope = requestScope()
  if (!at || !scope) return hook()
  const own = { ...scope }
  asked.set(own, { ...at, telling: true })
  return runInRequest(own, hook)
}

/**
 * Runs a request's answer in its scope: one instance of each store for its hooks, guards, loaders, actions,
 * endpoints and renders (made here, so a render's copy of the scope shares it), the session's part only when there
 * is one. Waits for the deferred work past `app.deferMaxTasks`, then writes the session. When that fails, the answer
 * is an error's, with none of the headers of the first: they may say that somebody signed in.
 */
export async function inRequest(
  at: Asked,
  platform: unknown,
  loaded: LoadedSession | undefined,
  waitFor: readonly Promise<unknown>[],
  answer: () => Promise<Response>,
  failed: (e: unknown, sent: Headers) => Promise<Response>,
  deferred: readonly Promise<unknown>[],
): Promise<Response> {
  const data = new Map<unknown, unknown>()
  data.set(URL_KEY, at.ctx.url)
  data.set(I18N_KEY, localeState(at.app, at.ctx))
  data.set(STORES_KEY, new Map())
  data.set(WAIT_UNTIL_KEY, (task: Promise<unknown>) => waitUntil(platform, task))
  const ends = loaded ? new Set<() => void>() : undefined
  if (loaded) {
    // The loaded session, not the session: a `session` store reads it, so that a request without one makes none.
    data.set(SESSION_KEY, loaded)
    data.set(END_KEY, ends)
  }
  const scope = { data }
  asked.set(scope, at)
  const response = await runInRequest(scope, answer)
  endRequest(data, response, deferred)
  if (waitFor.length > 0) await Promise.allSettled(waitFor)
  if (!loaded || !ends) return response
  try {
    // Before the session is written: `session`-scoped stores save into it.
    for (const end of ends) end()
    const committing = loaded.commit()
    const cookie = committing instanceof Promise ? await committing : committing
    return cookie ? withCookie(response, cookie) : response
  } catch (e) {
    // Nobody reads that answer: what writes it can stop.
    void response.body?.cancel().catch(() => {})
    return runInRequest(scope, () => failed(e, new Headers()))
  }
}
