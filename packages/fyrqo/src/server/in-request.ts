/** A request's scope: what everything that works for it shares, and whose error it is that nobody caught there. */
import { END_KEY, SESSION_KEY, STORES_KEY, URL_KEY, WAIT_UNTIL_KEY } from '#config/keys'
import type { App, HookContext } from './app-types.ts'
import { waitUntil } from './cache.ts'
import { withCookie } from './responses.ts'
import { requestScope, runInRequest } from './runtime.ts'
import type { LoadedSession } from './session.ts'

/** A request to `app`, and the status of its answer once there is one. */
export interface Asked {
  app: App
  ctx: HookContext
  status: number
}

const asked = new WeakMap<object, Asked>()

/** The request to `app` that the code at work belongs to: an error that reaches the server finds its own. */
export function askedOf(app: App): Asked | undefined {
  const scope = requestScope()
  const at = scope && asked.get(scope)
  return at?.app === app ? at : undefined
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
): Promise<Response> {
  const data = new Map<unknown, unknown>()
  data.set(URL_KEY, at.ctx.url)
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
  if (waitFor.length > 0) await Promise.allSettled(waitFor)
  if (!loaded || !ends) return response
  try {
    // Before the session is written: `session`-scoped stores save into it.
    for (const end of ends) end()
    const committing = loaded.commit()
    const cookie = committing instanceof Promise ? await committing : committing
    return cookie ? withCookie(response, cookie) : response
  } catch (e) {
    return runInRequest(scope, () => failed(e, new Headers()))
  }
}
